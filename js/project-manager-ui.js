/**
 * QIW Rail Builder 2.0 - Job & Multi-Rail Package Manager UI Controller
 */
(function (global) {
    'use strict';

    function esc(str) {
        return String(str === undefined || str === null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtTime(iso) {
        if (!iso) return 'Never';
        try {
            const d = new Date(iso);
            return d.toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit'
            });
        } catch {
            return String(iso);
        }
    }

    function statusClass(status) {
        const s = String(status || '').toLowerCase();
        if (s.includes('fabrication') || s.includes('released') || s.includes('completed')) return 'status-fab';
        if (s.includes('approval')) return 'status-approval';
        if (s.includes('revise') || s.includes('hold')) return 'status-revise';
        return '';
    }

    function downloadJSON(filename, dataObj) {
        const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function sanitizeFilename(s) {
        return String(s || 'project').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'project';
    }

    // Tiny dedicated IndexedDB store for persisting the user's selected PC FileSystemDirectoryHandle
    const PC_HANDLE_DB_NAME = 'qiw_guard_rail_pc_folder_db';
    const PC_HANDLE_STORE = 'handles';
    const PC_HANDLE_KEY = 'saveDir';

    function openPcHandleDB() {
        return new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
            const req = indexedDB.open(PC_HANDLE_DB_NAME, 1);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(PC_HANDLE_STORE)) {
                    db.createObjectStore(PC_HANDLE_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    async function loadSavedPcDirHandle() {
        try {
            const db = await openPcHandleDB();
            return await new Promise((resolve) => {
                const tx = db.transaction(PC_HANDLE_STORE, 'readonly');
                const req = tx.objectStore(PC_HANDLE_STORE).get(PC_HANDLE_KEY);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            });
        } catch {
            return null;
        }
    }

    async function savePcDirHandle(handle) {
        try {
            const db = await openPcHandleDB();
            return await new Promise((resolve) => {
                const tx = db.transaction(PC_HANDLE_STORE, 'readwrite');
                if (handle) {
                    tx.objectStore(PC_HANDLE_STORE).put(handle, PC_HANDLE_KEY);
                } else {
                    tx.objectStore(PC_HANDLE_STORE).delete(PC_HANDLE_KEY);
                }
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            });
        } catch {
            return false;
        }
    }

    class ProjectManagerUI {
        constructor(storeApi) {
            this.storeApi = storeApi;
            this.store = storeApi.store;
            this.selectedJobIdInModal = null;
            this.searchTerm = '';
            this.toastTimer = null;
            this.pcDirHandle = null;
            this.pcFolderName = null;
            this.savedPcDirHandle = null;
            this.userDeclinedPcSaveOnClose = false;
            this.startupPromptShown = false;
            this.pcWriteTimer = null;
        }

        mount() {
            this.renderTopbarShell();
            this.ensureModals();
            this.bindGlobalShortcuts();
            this.bindBeforeUnloadGuard();

            const structuralModalEvents = new Set(['jobCreated', 'jobDeleted', 'packageCreated', 'packageDeleted', 'imported']);
            const pcSyncEvents = new Set(['saved', 'jobUpdated', 'packageUpdated', 'snapshotCreated', 'imported']);
            this.store.subscribe((evt) => {
                this.renderTopbar();
                if (evt === 'init' && !this.startupPromptShown) {
                    this.startupPromptShown = true;
                    setTimeout(() => this.openStartupFolderPrompt(), 250);
                }
                if (pcSyncEvents.has(evt) && this.pcDirHandle) {
                    this.schedulePcFolderWrite();
                }
                const mgrModal = document.getElementById('rb2-manager-modal');
                if (mgrModal && !mgrModal.classList.contains('hidden')) {
                    if (structuralModalEvents.has(evt)) {
                        this.renderManagerModal();
                    } else if (evt === 'jobUpdated' || evt === 'packageUpdated') {
                        // Refresh left list badges without clobbering focused inputs in detail pane
                        this.renderJobsList();
                    }
                }
                const revModal = document.getElementById('rb2-revisions-modal');
                if (revModal && !revModal.classList.contains('hidden')) {
                    if (evt === 'snapshotCreated' || evt === 'snapshotRestored' || evt === 'snapshotDeleted') {
                        this.renderRevisionsModal();
                    }
                }
            });

            this.renderTopbar();
            if (this.store.initialized && !this.startupPromptShown) {
                this.startupPromptShown = true;
                setTimeout(() => this.openStartupFolderPrompt(), 250);
            }
        }

        showToast(msg, isError = false) {
            let el = document.getElementById('rb2-toast');
            if (!el) {
                el = document.createElement('div');
                el.id = 'rb2-toast';
                document.body.appendChild(el);
            }
            el.className = `rb2-toast${isError ? ' error' : ''}`;
            el.textContent = msg;
            el.classList.remove('hidden');
            clearTimeout(this.toastTimer);
            this.toastTimer = setTimeout(() => {
                el.classList.add('hidden');
            }, 3000);
        }

        bindGlobalShortcuts() {
            document.addEventListener('keydown', (e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    this.store.saveCurrentPackage({ silent: false }).then(ok => {
                        if (ok) this.showToast('Job & active package saved');
                    });
                }
            });
        }

        renderTopbarShell() {
            const mount = document.getElementById('rb2-topbar-mount');
            if (!mount) return;
            mount.innerHTML = `
                <div class="rb2-topbar" id="rb2-topbar">
                    <div class="rb2-topbar-left">
                        <button type="button" class="rb2-pill-btn primary" id="rb2-open-jobs-btn" title="Open Job & Multi-Rail Package Manager">
                            <i data-lucide="folder-kanban" style="width:14px;height:14px;"></i>
                            <span>Jobs</span>
                            <span class="count-chip" id="rb2-job-count">1</span>
                        </button>
                        <div class="rb2-job-crumb" id="rb2-active-job-crumb" title="Click to manage current Job & Fab Packages">
                            <span class="job-no" id="rb2-active-job-no">J-303</span>
                            <span class="job-name" id="rb2-active-job-name">QUALITY IRONWORKS PROJECT</span>
                        </div>
                        <div class="rb2-divider"></div>
                        <div class="rb2-pkg-strip" id="rb2-pkg-tabs-strip"></div>
                        <button type="button" class="rb2-pkg-add-btn" id="rb2-quick-add-pkg-btn" title="Add another Rail Fab Package to this Job">
                            <i data-lucide="plus" style="width:13px;height:13px;"></i>
                            <span>Package</span>
                        </button>
                    </div>
                    <div class="rb2-topbar-right">
                        <button type="button" class="rb2-save-pill" id="rb2-save-now-btn" title="Save now (Ctrl+S)">
                            <span class="dot-sm"></span>
                            <span id="rb2-save-status-text">Saved</span>
                        </button>
                        <button type="button" class="rb2-cloud-pill" id="rb2-pcfolder-btn" title="Select or manage PC save folder for this job">
                            <i data-lucide="folder" style="width:14px;height:14px;"></i>
                            <span id="rb2-pcfolder-status-text" style="max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Save Folder</span>
                        </button>
                        <button type="button" class="rb2-pill-btn" id="rb2-exit-save-btn" title="Save &amp; Exit — ask whether to save job to your PC before closing">
                            <i data-lucide="log-out" style="width:14px;height:14px;"></i>
                            <span>Exit</span>
                        </button>
                        <button type="button" class="rb2-pill-btn" id="rb2-open-revisions-btn" title="Manage Revision Snapshots for active package">
                            <i data-lucide="history" style="width:14px;height:14px;"></i>
                            <span>Revisions</span>
                        </button>
                        <button type="button" class="rb2-cloud-pill" id="rb2-open-cloud-btn" title="Configure or sync Firebase Cloud Storage">
                            <i data-lucide="cloud" style="width:14px;height:14px;"></i>
                            <span id="rb2-cloud-status-text">Cloud: Local</span>
                        </button>
                    </div>
                </div>
            `;

            document.getElementById('rb2-open-jobs-btn').addEventListener('click', () => this.openManagerModal());
            document.getElementById('rb2-active-job-crumb').addEventListener('click', () => this.openManagerModal());
            document.getElementById('rb2-quick-add-pkg-btn').addEventListener('click', () => this.openQuickAddPackageModal());
            document.getElementById('rb2-save-now-btn').addEventListener('click', async () => {
                const ok = await this.store.saveCurrentPackage({ silent: false });
                if (ok) {
                    if (this.pcDirHandle) {
                        const wrote = await this.writeActiveJobToPcFolder({ silent: false });
                        if (wrote) return;
                    }
                    this.showToast('Saved locally' + (this.store.cloud.isEnabled() ? ' & queued cloud sync' : ''));
                }
            });
            document.getElementById('rb2-pcfolder-btn').addEventListener('click', () => this.openStartupFolderPrompt(true));
            document.getElementById('rb2-exit-save-btn').addEventListener('click', () => this.handleExplicitExitRequest());
            document.getElementById('rb2-open-revisions-btn').addEventListener('click', () => this.openRevisionsModal());
            document.getElementById('rb2-open-cloud-btn').addEventListener('click', () => this.openCloudModal());

            if (global.lucide) global.lucide.createIcons();
        }

        renderTopbar() {
            const job = this.store.getActiveJob();
            const pkg = this.store.getActivePackage();
            const countEl = document.getElementById('rb2-job-count');
            const jobNoEl = document.getElementById('rb2-active-job-no');
            const jobNameEl = document.getElementById('rb2-active-job-name');
            const stripEl = document.getElementById('rb2-pkg-tabs-strip');
            const saveBtn = document.getElementById('rb2-save-now-btn');
            const saveText = document.getElementById('rb2-save-status-text');
            const cloudBtn = document.getElementById('rb2-open-cloud-btn');
            const cloudText = document.getElementById('rb2-cloud-status-text');

            if (countEl) countEl.textContent = String(this.store.jobs.length);
            if (job && jobNoEl && jobNameEl) {
                jobNoEl.textContent = job.jobNo || 'NO JOB #';
                jobNameEl.textContent = job.jobName || 'Untitled Job';
            }

            if (job && stripEl) {
                stripEl.innerHTML = job.packages.map(p => {
                    const isActive = pkg && p.id === pkg.id;
                    const st = this.store.getPackageStats(p);
                    return `
                        <button type="button" class="rb2-pkg-tab${isActive ? ' active' : ''}" data-pkg-id="${esc(p.id)}" title="${esc(p.fabNo)} — ${esc(p.name)} (${esc(p.category)}, Rev ${esc(p.revision)})">
                            <span class="fab-tag">${esc(p.fabNo)}</span>
                            <span>${esc(p.name)}</span>
                            <span class="set-badge">${st.setCount}</span>
                        </button>
                    `;
                }).join('');

                stripEl.querySelectorAll('.rb2-pkg-tab').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const targetPkgId = btn.getAttribute('data-pkg-id');
                        if (pkg && targetPkgId === pkg.id) return;
                        await this.store.switchTo(job.id, targetPkgId);
                        const activeP = this.store.getActivePackage();
                        if (activeP) this.showToast(`Switched to ${activeP.fabNo} — ${activeP.name}`);
                    });
                });
            }

            if (saveBtn && saveText) {
                saveBtn.classList.remove('status-dirty', 'status-saving', 'status-error');
                if (this.store.saveStatus === 'saving') {
                    saveBtn.classList.add('status-saving');
                    saveText.textContent = 'Saving...';
                } else if (this.store.saveStatus === 'dirty') {
                    saveBtn.classList.add('status-dirty');
                    saveText.textContent = 'Unsaved';
                } else if (this.store.saveStatus === 'error') {
                    saveBtn.classList.add('status-error');
                    saveText.textContent = 'Save Error';
                } else {
                    saveText.textContent = 'Saved';
                }
            }

            if (cloudBtn && cloudText) {
                const enabled = this.store.cloud.isEnabled();
                cloudBtn.classList.toggle('connected', enabled);
                cloudText.textContent = enabled
                    ? `Cloud: ${this.store.cloud.config.workspaceId || 'Synced'}`
                    : 'Cloud: Local';
            }

            const pcBtn = document.getElementById('rb2-pcfolder-btn');
            const pcText = document.getElementById('rb2-pcfolder-status-text');
            if (pcBtn && pcText) {
                const linked = !!this.pcDirHandle;
                pcBtn.classList.toggle('connected', linked);
                pcText.textContent = linked
                    ? `Folder: ${this.pcFolderName || this.pcDirHandle.name || 'Linked'}`
                    : 'Save Folder';
            }
        }

        ensureModals() {
            if (document.getElementById('rb2-modals-root')) return;
            const root = document.createElement('div');
            root.id = 'rb2-modals-root';
            root.innerHTML = `
                <!-- Main Job & Multi-Rail Package Manager Modal -->
                <div id="rb2-manager-modal" class="rb2-modal-overlay hidden">
                    <div class="rb2-modal-shell">
                        <div class="rb2-modal-header">
                            <div class="rb2-modal-title">
                                <i data-lucide="briefcase" style="width:20px;height:20px;"></i>
                                <span>QIW Job & Multi-Rail Package Manager</span>
                            </div>
                            <button type="button" class="rb2-modal-close" id="rb2-close-manager" title="Close">&times;</button>
                        </div>
                        <div class="rb2-manager-body">
                            <div class="rb2-jobs-pane">
                                <div class="rb2-jobs-toolbar">
                                    <input type="text" id="rb2-job-search" class="rb2-search-input" placeholder="Search Job #, Name, GC, Fab #..." />
                                    <div class="rb2-jobs-btn-row">
                                        <button type="button" class="rb2-btn-sm primary" id="rb2-new-job-btn" style="flex:1;">
                                            <i data-lucide="folder-plus" style="width:14px;height:14px;"></i> New Job
                                        </button>
                                        <button type="button" class="rb2-btn-sm" id="rb2-import-json-btn" title="Import .qiwproj.json Job or Workspace Backup">
                                            <i data-lucide="upload" style="width:14px;height:14px;"></i> Import
                                        </button>
                                        <input type="file" id="rb2-import-file-input" accept=".json,.qiwproj.json" class="hidden" />
                                    </div>
                                </div>
                                <div class="rb2-jobs-list" id="rb2-jobs-list"></div>
                                <div class="rb2-jobs-footer">
                                    <button type="button" class="rb2-btn-sm" id="rb2-export-workspace-btn" style="flex:1;" title="Download JSON backup of all saved Jobs">
                                        <i data-lucide="hard-drive-download" style="width:14px;height:14px;"></i> Backup All Jobs
                                    </button>
                                </div>
                            </div>
                            <div class="rb2-detail-pane" id="rb2-detail-pane"></div>
                        </div>
                    </div>
                </div>

                <!-- Edit / Add Package Modal -->
                <div id="rb2-pkg-modal" class="rb2-modal-overlay hidden">
                    <div class="rb2-modal-shell compact">
                        <div class="rb2-modal-header">
                            <div class="rb2-modal-title">
                                <i data-lucide="layers" style="width:18px;height:18px;"></i>
                                <span id="rb2-pkg-modal-title">Edit Rail Fab Package</span>
                            </div>
                            <button type="button" class="rb2-modal-close" id="rb2-close-pkg-modal">&times;</button>
                        </div>
                        <div style="padding:20px 22px; overflow-y:auto;" id="rb2-pkg-modal-body"></div>
                    </div>
                </div>

                <!-- Revision Snapshots Modal -->
                <div id="rb2-revisions-modal" class="rb2-modal-overlay hidden">
                    <div class="rb2-modal-shell compact">
                        <div class="rb2-modal-header">
                            <div class="rb2-modal-title">
                                <i data-lucide="history" style="width:18px;height:18px;"></i>
                                <span>Revision Snapshots</span>
                            </div>
                            <button type="button" class="rb2-modal-close" id="rb2-close-revisions">&times;</button>
                        </div>
                        <div style="padding:20px 22px; overflow-y:auto;" id="rb2-revisions-body"></div>
                    </div>
                </div>

                <!-- Cloud Storage & Sync Modal -->
                <div id="rb2-cloud-modal" class="rb2-modal-overlay hidden">
                    <div class="rb2-modal-shell compact">
                        <div class="rb2-modal-header">
                            <div class="rb2-modal-title">
                                <i data-lucide="cloud" style="width:18px;height:18px;"></i>
                                <span>Firebase Cloud Sync (Rail Builder 2.0)</span>
                            </div>
                            <button type="button" class="rb2-modal-close" id="rb2-close-cloud">&times;</button>
                        </div>
                        <div style="padding:20px 22px; overflow-y:auto;" id="rb2-cloud-body"></div>
                    </div>
                </div>

                <!-- Startup / Manage PC Save Folder Modal -->
                <div id="rb2-pcfolder-startup-modal" class="rb2-modal-overlay hidden" style="z-index: 12000;">
                    <div class="rb2-modal-shell compact" style="max-width: 500px;">
                        <div class="rb2-modal-header">
                            <div class="rb2-modal-title">
                                <i data-lucide="folder-open" style="width:18px;height:18px;color:#00d2ff;"></i>
                                <span id="rb2-pcfolder-modal-title">Select Save Folder on Your PC</span>
                            </div>
                            <button type="button" class="rb2-modal-close" id="rb2-close-pcfolder-startup" title="Close">&times;</button>
                        </div>
                        <div style="padding:20px 22px; overflow-y:auto;" id="rb2-pcfolder-startup-body"></div>
                    </div>
                </div>

                <!-- Close / Exit Save Confirmation Modal -->
                <div id="rb2-close-save-modal" class="rb2-modal-overlay hidden" style="z-index: 12100;">
                    <div class="rb2-modal-shell compact" style="max-width: 480px;">
                        <div class="rb2-modal-header">
                            <div class="rb2-modal-title">
                                <i data-lucide="save" style="width:18px;height:18px;color:#f59e0b;"></i>
                                <span>Save This Job Before Closing?</span>
                            </div>
                            <button type="button" class="rb2-modal-close" id="rb2-close-exit-modal" title="Cancel">&times;</button>
                        </div>
                        <div style="padding:20px 22px; overflow-y:auto;" id="rb2-close-save-body"></div>
                    </div>
                </div>
            `;
            document.body.appendChild(root);

            // Close handlers
            document.getElementById('rb2-close-manager').addEventListener('click', () => {
                document.getElementById('rb2-manager-modal').classList.add('hidden');
            });
            document.getElementById('rb2-close-pkg-modal').addEventListener('click', () => {
                document.getElementById('rb2-pkg-modal').classList.add('hidden');
            });
            document.getElementById('rb2-close-revisions').addEventListener('click', () => {
                document.getElementById('rb2-revisions-modal').classList.add('hidden');
            });
            document.getElementById('rb2-close-pcfolder-startup').addEventListener('click', () => {
                document.getElementById('rb2-pcfolder-startup-modal').classList.add('hidden');
            });
            document.getElementById('rb2-close-exit-modal').addEventListener('click', () => {
                document.getElementById('rb2-close-save-modal').classList.add('hidden');
            });
            document.getElementById('rb2-close-cloud').addEventListener('click', () => {
                document.getElementById('rb2-cloud-modal').classList.add('hidden');
            });

            // Backdrop click close
            ['rb2-manager-modal', 'rb2-pkg-modal', 'rb2-revisions-modal', 'rb2-cloud-modal'].forEach(id => {
                const el = document.getElementById(id);
                el.addEventListener('click', (e) => {
                    if (e.target === el) el.classList.add('hidden');
                });
            });

            // Search
            document.getElementById('rb2-job-search').addEventListener('input', (e) => {
                this.searchTerm = e.target.value.trim().toLowerCase();
                this.renderJobsList();
            });

            // New Job
            document.getElementById('rb2-new-job-btn').addEventListener('click', async () => {
                const nextNum = 45000 + this.store.jobs.length + 1;
                const job = await this.store.createJob({
                    jobNo: String(nextNum),
                    jobName: `NEW PROJECT ${this.store.jobs.length + 1}`,
                    gc: 'GENERAL CONTRACTOR',
                    address: '',
                    cityState: 'HOUSTON, TX',
                    drawnBy: 'ENG',
                    checkedBy: 'QIW',
                    initialFabNo: 'F001',
                    initialPkgName: 'Balcony Rails',
                    initialPkgCategory: 'Balcony Rail'
                });
                this.selectedJobIdInModal = job.id;
                this.renderManagerModal();
                this.showToast(`Created Job ${job.jobNo}`);
            });

            // Import JSON
            const fileInput = document.getElementById('rb2-import-file-input');
            document.getElementById('rb2-import-json-btn').addEventListener('click', () => {
                fileInput.value = '';
                fileInput.click();
            });
            fileInput.addEventListener('change', async (e) => {
                const file = e.target.files && e.target.files[0];
                if (!file) return;
                try {
                    const text = await file.text();
                    const parsed = JSON.parse(text);
                    const imported = await this.store.importFromJSON(parsed);
                    if (imported.length > 0) {
                        this.selectedJobIdInModal = imported[0].id;
                    }
                    this.renderManagerModal();
                    this.showToast(`Imported ${imported.length} Job(s) from ${file.name}`);
                } catch (err) {
                    this.showToast(`Import failed: ${err.message}`, true);
                }
            });

            // Backup All Jobs
            document.getElementById('rb2-export-workspace-btn').addEventListener('click', async () => {
                const payload = await this.store.exportWorkspaceBackupJSON();
                const stamp = new Date().toISOString().slice(0, 10);
                downloadJSON(`QIW_RailBuilder2_AllJobs_${stamp}.qiwproj.json`, payload);
                this.showToast(`Exported backup of ${payload.jobs.length} Job(s)`);
            });
        }

        async openManagerModal() {
            await this.store.saveCurrentPackage({ silent: true, skipCloud: true });
            this.selectedJobIdInModal = this.store.activeJobId || (this.store.jobs[0] && this.store.jobs[0].id);
            document.getElementById('rb2-manager-modal').classList.remove('hidden');
            this.renderManagerModal();
        }

        renderManagerModal() {
            this.renderJobsList();
            this.renderSelectedJobDetail();
            if (global.lucide) global.lucide.createIcons();
        }

        renderJobsList() {
            const listEl = document.getElementById('rb2-jobs-list');
            if (!listEl) return;

            const q = this.searchTerm;
            const filtered = this.store.jobs.filter(j => {
                if (!q) return true;
                const hay = [
                    j.jobNo, j.jobName, j.gc, j.cityState, j.status,
                    ...(j.packages || []).map(p => `${p.fabNo} ${p.name} ${p.category}`)
                ].join(' ').toLowerCase();
                return hay.includes(q);
            });

            if (filtered.length === 0) {
                listEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-dim);font-size:0.8rem;">No matching jobs found.</div>`;
                return;
            }

            listEl.innerHTML = filtered.map(j => {
                const isSelected = j.id === this.selectedJobIdInModal;
                const isActive = j.id === this.store.activeJobId;
                const st = this.store.getJobStats(j);
                return `
                    <div class="rb2-job-item${isSelected ? ' selected' : ''}" data-job-id="${esc(j.id)}">
                        <div class="rb2-job-item-top">
                            <span class="rb2-job-item-no">${esc(j.jobNo)}${isActive ? ' • ACTIVE' : ''}</span>
                            <span class="rb2-status-chip ${statusClass(j.status)}">${esc(j.status || 'In Progress')}</span>
                        </div>
                        <div class="rb2-job-item-name">${esc(j.jobName)}</div>
                        <div class="rb2-job-item-meta">
                            <span>${st.pkgCount} pkg • ${st.totalSets} sets</span>
                            <span>${fmtTime(j.updatedAt)}</span>
                        </div>
                    </div>
                `;
            }).join('');

            listEl.querySelectorAll('.rb2-job-item').forEach(el => {
                el.addEventListener('click', () => {
                    this.selectedJobIdInModal = el.getAttribute('data-job-id');
                    this.renderManagerModal();
                });
            });
        }

        renderSelectedJobDetail() {
            const pane = document.getElementById('rb2-detail-pane');
            if (!pane) return;

            const job = this.store.jobs.find(j => j.id === this.selectedJobIdInModal) || this.store.getActiveJob();
            if (!job) {
                pane.innerHTML = `<div style="color:var(--text-dim);padding:30px;">Select or create a Job.</div>`;
                return;
            }
            this.selectedJobIdInModal = job.id;
            const isActiveJob = job.id === this.store.activeJobId;
            const jobStats = this.store.getJobStats(job);

            const statusOptions = this.storeApi.JOB_STATUSES.map(s =>
                `<option value="${esc(s)}"${job.status === s ? ' selected' : ''}>${esc(s)}</option>`
            ).join('');

            const catOptions = this.storeApi.PACKAGE_CATEGORIES.map(c =>
                `<option value="${esc(c)}">${esc(c)}</option>`
            ).join('');

            const nextFabSuggestion = `F${String(job.packages.length + 1).padStart(3, '0')}`;

            pane.innerHTML = `
                <!-- Job Metadata Card -->
                <div class="rb2-section-card">
                    <div class="rb2-section-head">
                        <h3><i data-lucide="building-2" style="width:16px;height:16px;"></i> Job Information (${jobStats.pkgCount} Packages • ${jobStats.totalSets} Rail Sets • ${jobStats.totalQty} Total Qty)</h3>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            <button type="button" class="rb2-btn-sm" id="rb2-export-job-json" title="Export this Job & all its packages as .qiwproj.json">
                                <i data-lucide="download" style="width:13px;height:13px;"></i> Export .qiwproj.json
                            </button>
                            <button type="button" class="rb2-btn-sm" id="rb2-dup-job-btn">
                                <i data-lucide="copy" style="width:13px;height:13px;"></i> Duplicate Job
                            </button>
                            <button type="button" class="rb2-btn-sm danger" id="rb2-del-job-btn">
                                <i data-lucide="trash-2" style="width:13px;height:13px;"></i> Delete
                            </button>
                        </div>
                    </div>
                    <div class="rb2-form-grid">
                        <div class="rb2-field">
                            <label>Job Number</label>
                            <input type="text" id="rb2-f-jobNo" value="${esc(job.jobNo)}" />
                        </div>
                        <div class="rb2-field span-2">
                            <label>Job Name</label>
                            <input type="text" id="rb2-f-jobName" value="${esc(job.jobName)}" />
                        </div>
                        <div class="rb2-field">
                            <label>General Contractor (GC)</label>
                            <input type="text" id="rb2-f-gc" value="${esc(job.gc)}" />
                        </div>
                        <div class="rb2-field">
                            <label>Address</label>
                            <input type="text" id="rb2-f-address" value="${esc(job.address)}" />
                        </div>
                        <div class="rb2-field">
                            <label>City / State</label>
                            <input type="text" id="rb2-f-cityState" value="${esc(job.cityState)}" />
                        </div>
                        <div class="rb2-field">
                            <label>Drawn By</label>
                            <input type="text" id="rb2-f-drawnBy" value="${esc(job.drawnBy)}" />
                        </div>
                        <div class="rb2-field">
                            <label>Checked By</label>
                            <input type="text" id="rb2-f-checkedBy" value="${esc(job.checkedBy)}" />
                        </div>
                        <div class="rb2-field">
                            <label>Job Status</label>
                            <select id="rb2-f-status">${statusOptions}</select>
                        </div>
                        <div class="rb2-field span-3">
                            <label>Job Notes</label>
                            <input type="text" id="rb2-f-notes" value="${esc(job.notes)}" placeholder="Submittal notes, architect contacts, field dim remarks..." />
                        </div>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;">
                        <span style="font-size:0.72rem;color:var(--text-dim);">
                            Updated: ${fmtTime(job.updatedAt)}${job.lastCloudSyncAt ? ` • Cloud Synced: ${fmtTime(job.lastCloudSyncAt)}` : ''}
                        </span>
                        <button type="button" class="rb2-btn-sm primary" id="rb2-save-job-meta">
                            <i data-lucide="check" style="width:13px;height:13px;"></i> Save Job Details
                        </button>
                    </div>
                </div>

                <!-- Multi-Rail Fab Packages Card -->
                <div class="rb2-section-card">
                    <div class="rb2-section-head">
                        <h3><i data-lucide="layers" style="width:16px;height:16px;"></i> Multi-Rail Fab Packages</h3>
                        <span style="font-size:0.74rem;color:var(--text-dim);">Each package has its own Fab #, Finish, Revision & Rail Sets</span>
                    </div>
                    <div class="rb2-pkg-grid" id="rb2-pkg-cards-grid">
                        ${job.packages.map(p => {
                            const pStats = this.store.getPackageStats(p);
                            const isActivePkg = isActiveJob && p.id === this.store.activePackageId;
                            const finishLabel = p.finish === 'custom' ? (p.customFinish || 'Custom') : (p.finish === 'raw' ? 'Raw' : 'Primer');
                            return `
                                <div class="rb2-pkg-card${isActivePkg ? ' active-pkg' : ''}" data-pkg-id="${esc(p.id)}">
                                    <div class="rb2-pkg-card-head">
                                        <div>
                                            <div class="rb2-pkg-fab">${esc(p.fabNo)} ${isActivePkg ? '<span style="color:#00ff88;font-size:0.68rem;">• OPEN IN CAD</span>' : ''}</div>
                                            <div class="rb2-pkg-name">${esc(p.name)}</div>
                                            <div class="rb2-pkg-sub">${esc(p.category)} • Rev ${esc(p.revision)} • ${esc(finishLabel)}</div>
                                        </div>
                                        <span class="rb2-status-chip ${statusClass(p.status)}">${esc(p.status || 'Draft')}</span>
                                    </div>
                                    <div class="rb2-pkg-stats">
                                        <span>Sets: ${pStats.setCount}</span>
                                        <span>Qty: ${pStats.totalQty}</span>
                                        <span>Snaps: ${(p.revisions || []).length}</span>
                                    </div>
                                    <div class="rb2-pkg-actions">
                                        <button type="button" class="rb2-btn-sm primary rb2-act-open" data-pkg-id="${esc(p.id)}">
                                            ${isActivePkg ? 'Working Here' : 'Open in CAD'}
                                        </button>
                                        <button type="button" class="rb2-btn-sm rb2-act-edit" data-pkg-id="${esc(p.id)}" title="Edit Fab No, Finish, Revision, Status">
                                            Edit
                                        </button>
                                        <button type="button" class="rb2-btn-sm rb2-act-dup" data-pkg-id="${esc(p.id)}" title="Duplicate this Rail Package">
                                            Copy
                                        </button>
                                        <button type="button" class="rb2-btn-sm amber rb2-act-export" data-pkg-id="${esc(p.id)}" title="Open Blueprint & FBOM Export for this Package">
                                            Export PDF/ZIP
                                        </button>
                                        ${job.packages.length > 1 ? `<button type="button" class="rb2-btn-sm danger rb2-act-del" data-pkg-id="${esc(p.id)}" title="Delete Package">&times;</button>` : ''}
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>

                    <!-- Inline Add New Package -->
                    <div class="rb2-add-pkg-row">
                        <input type="text" id="rb2-new-pkg-fab" value="${esc(nextFabSuggestion)}" placeholder="Fab # (e.g. F105)" />
                        <input type="text" id="rb2-new-pkg-name" placeholder="Package Name (e.g. Patio Rails S10)" />
                        <select id="rb2-new-pkg-cat">${catOptions}</select>
                        <button type="button" class="rb2-btn-sm primary" id="rb2-add-pkg-submit">
                            <i data-lucide="plus" style="width:14px;height:14px;"></i> Add Package
                        </button>
                    </div>
                </div>
            `;

            // Bind Job Meta Save
            document.getElementById('rb2-save-job-meta').addEventListener('click', async () => {
                await this.store.updateJobMeta(job.id, {
                    jobNo: document.getElementById('rb2-f-jobNo').value.trim() || 'J-303',
                    jobName: document.getElementById('rb2-f-jobName').value.trim() || 'UNTITLED PROJECT',
                    gc: document.getElementById('rb2-f-gc').value.trim(),
                    address: document.getElementById('rb2-f-address').value.trim(),
                    cityState: document.getElementById('rb2-f-cityState').value.trim(),
                    drawnBy: document.getElementById('rb2-f-drawnBy').value.trim(),
                    checkedBy: document.getElementById('rb2-f-checkedBy').value.trim(),
                    status: document.getElementById('rb2-f-status').value,
                    notes: document.getElementById('rb2-f-notes').value.trim()
                });
                this.showToast(`Saved Job ${job.jobNo} details & synced title block`);
            });

            // Export Job JSON
            document.getElementById('rb2-export-job-json').addEventListener('click', async () => {
                const payload = await this.store.exportJobToJSON(job.id);
                const fname = `${sanitizeFilename(job.jobNo)}_${sanitizeFilename(job.jobName)}.qiwproj.json`;
                downloadJSON(fname, payload);
                this.showToast(`Exported ${fname}`);
            });

            // Duplicate Job
            document.getElementById('rb2-dup-job-btn').addEventListener('click', async () => {
                const copy = await this.store.duplicateJob(job.id);
                if (copy) {
                    this.selectedJobIdInModal = copy.id;
                    this.renderManagerModal();
                    this.showToast(`Duplicated Job as "${copy.jobName}"`);
                }
            });

            // Delete Job
            document.getElementById('rb2-del-job-btn').addEventListener('click', async () => {
                if (this.store.jobs.length <= 1) {
                    this.showToast('Create another Job before deleting the last one.', true);
                    return;
                }
                if (!confirm(`Delete Job "${job.jobNo} - ${job.jobName}" and all ${job.packages.length} package(s)?`)) return;
                try {
                    await this.store.deleteJob(job.id);
                    this.selectedJobIdInModal = this.store.activeJobId;
                    this.renderManagerModal();
                    this.showToast(`Deleted Job ${job.jobNo}`);
                } catch (err) {
                    this.showToast(err.message, true);
                }
            });

            // Add Package Inline
            document.getElementById('rb2-add-pkg-submit').addEventListener('click', async () => {
                const fabNo = document.getElementById('rb2-new-pkg-fab').value.trim() || nextFabSuggestion;
                const cat = document.getElementById('rb2-new-pkg-cat').value;
                const name = document.getElementById('rb2-new-pkg-name').value.trim() || `${cat}s`;
                const pkg = await this.store.addPackage(job.id, {
                    fabNo,
                    name,
                    category: cat,
                    description: `${name.toUpperCase()} DETAILS`,
                    activate: true
                });
                this.renderManagerModal();
                this.showToast(`Added & opened ${pkg.fabNo} — ${pkg.name}`);
            });

            // Package Card Actions
            pane.querySelectorAll('.rb2-act-open').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const pkgId = btn.getAttribute('data-pkg-id');
                    await this.store.switchTo(job.id, pkgId);
                    document.getElementById('rb2-manager-modal').classList.add('hidden');
                    const p = this.store.getActivePackage();
                    this.showToast(`Opened ${job.jobNo} / ${p.fabNo} — ${p.name}`);
                });
            });

            pane.querySelectorAll('.rb2-act-edit').forEach(btn => {
                btn.addEventListener('click', () => {
                    const pkgId = btn.getAttribute('data-pkg-id');
                    this.openEditPackageModal(job.id, pkgId);
                });
            });

            pane.querySelectorAll('.rb2-act-dup').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const pkgId = btn.getAttribute('data-pkg-id');
                    const copy = await this.store.duplicatePackage(job.id, pkgId);
                    this.renderManagerModal();
                    if (copy) this.showToast(`Duplicated package as ${copy.fabNo}`);
                });
            });

            pane.querySelectorAll('.rb2-act-export').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const pkgId = btn.getAttribute('data-pkg-id');
                    await this.store.switchTo(job.id, pkgId);
                    document.getElementById('rb2-manager-modal').classList.add('hidden');
                    if (typeof global.openExportModal === 'function') {
                        global.openExportModal();
                    }
                });
            });

            pane.querySelectorAll('.rb2-act-del').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const pkgId = btn.getAttribute('data-pkg-id');
                    const target = job.packages.find(p => p.id === pkgId);
                    if (!target) return;
                    if (!confirm(`Delete package "${target.fabNo} — ${target.name}"?`)) return;
                    try {
                        await this.store.deletePackage(job.id, pkgId);
                        this.renderManagerModal();
                        this.showToast(`Deleted package ${target.fabNo}`);
                    } catch (err) {
                        this.showToast(err.message, true);
                    }
                });
            });
        }

        openQuickAddPackageModal() {
            const job = this.store.getActiveJob();
            if (!job) return;
            const nextFab = `F${String(job.packages.length + 1).padStart(3, '0')}`;
            this.renderPackageEditorModal({
                mode: 'create',
                job,
                pkg: {
                    fabNo: nextFab,
                    name: '',
                    category: 'Patio Rail',
                    description: 'PATIO RAIL DETAILS',
                    drawingLog: 'FOR FABRICATION',
                    revision: '0',
                    finish: 'primer',
                    customFinish: '',
                    status: 'Draft',
                    needFBOM: true,
                    notes: ''
                }
            });
        }

        openEditPackageModal(jobId, pkgId) {
            const job = this.store.jobs.find(j => j.id === jobId);
            if (!job) return;
            const pkg = job.packages.find(p => p.id === pkgId);
            if (!pkg) return;
            this.renderPackageEditorModal({ mode: 'edit', job, pkg });
        }

        renderPackageEditorModal({ mode, job, pkg }) {
            const modal = document.getElementById('rb2-pkg-modal');
            const titleEl = document.getElementById('rb2-pkg-modal-title');
            const body = document.getElementById('rb2-pkg-modal-body');

            titleEl.textContent = mode === 'create'
                ? `Add Rail Fab Package to ${job.jobNo}`
                : `Edit Package ${pkg.fabNo} — ${pkg.name}`;

            const catOpts = this.storeApi.PACKAGE_CATEGORIES.map(c =>
                `<option value="${esc(c)}"${pkg.category === c ? ' selected' : ''}>${esc(c)}</option>`
            ).join('');
            const statusOpts = this.storeApi.PACKAGE_STATUSES.map(s =>
                `<option value="${esc(s)}"${pkg.status === s ? ' selected' : ''}>${esc(s)}</option>`
            ).join('');

            body.innerHTML = `
                <div class="rb2-form-grid cols-2">
                    <div class="rb2-field">
                        <label>Fab Number *</label>
                        <input type="text" id="rb2-pm-fabNo" value="${esc(pkg.fabNo)}" placeholder="e.g. F016" />
                    </div>
                    <div class="rb2-field">
                        <label>Package Name *</label>
                        <input type="text" id="rb2-pm-name" value="${esc(pkg.name)}" placeholder="e.g. Patio Rails S10" />
                    </div>
                    <div class="rb2-field">
                        <label>Category</label>
                        <select id="rb2-pm-cat">${catOpts}</select>
                    </div>
                    <div class="rb2-field">
                        <label>Status</label>
                        <select id="rb2-pm-status">${statusOpts}</select>
                    </div>
                    <div class="rb2-field">
                        <label>Revision</label>
                        <input type="text" id="rb2-pm-rev" value="${esc(pkg.revision)}" />
                    </div>
                    <div class="rb2-field">
                        <label>Finish</label>
                        <select id="rb2-pm-finish">
                            <option value="primer"${pkg.finish === 'primer' ? ' selected' : ''}>Primer</option>
                            <option value="raw"${pkg.finish === 'raw' ? ' selected' : ''}>Raw</option>
                            <option value="custom"${pkg.finish === 'custom' ? ' selected' : ''}>Custom...</option>
                        </select>
                    </div>
                    <div class="rb2-field span-2${pkg.finish === 'custom' ? '' : ' hidden'}" id="rb2-pm-custom-finish-wrap">
                        <label>Custom Finish</label>
                        <input type="text" id="rb2-pm-customFinish" value="${esc(pkg.customFinish)}" placeholder="e.g. Powder Coat - Gloss Black" />
                    </div>
                    <div class="rb2-field">
                        <label>Title Block Description</label>
                        <input type="text" id="rb2-pm-desc" value="${esc(pkg.description)}" />
                    </div>
                    <div class="rb2-field">
                        <label>Drawing Log Info</label>
                        <input type="text" id="rb2-pm-log" value="${esc(pkg.drawingLog)}" />
                    </div>
                    <div class="rb2-field span-2">
                        <label>Package Notes</label>
                        <input type="text" id="rb2-pm-notes" value="${esc(pkg.notes)}" placeholder="Special embed notes, finish specs, architect comments..." />
                    </div>
                </div>
                <div style="margin-top:12px;">
                    <label style="display:flex;align-items:center;gap:8px;font-size:0.82rem;cursor:pointer;">
                        <input type="checkbox" id="rb2-pm-fbom"${pkg.needFBOM ? ' checked' : ''} style="accent-color:var(--accent-primary);" />
                        Include Tekla PowerFab FBOM Excel on export
                    </label>
                </div>
                <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;padding-top:14px;border-top:1px solid var(--border-color);">
                    <button type="button" class="rb2-btn-sm" id="rb2-pm-cancel">Cancel</button>
                    <button type="button" class="rb2-btn-sm primary" id="rb2-pm-save">
                        ${mode === 'create' ? 'Create & Open Package' : 'Save Package'}
                    </button>
                </div>
            `;

            const finSel = document.getElementById('rb2-pm-finish');
            const customWrap = document.getElementById('rb2-pm-custom-finish-wrap');
            finSel.addEventListener('change', () => {
                customWrap.classList.toggle('hidden', finSel.value !== 'custom');
            });

            document.getElementById('rb2-pm-cancel').addEventListener('click', () => {
                modal.classList.add('hidden');
            });

            document.getElementById('rb2-pm-save').addEventListener('click', async () => {
                const cat = document.getElementById('rb2-pm-cat').value;
                const fabNo = document.getElementById('rb2-pm-fabNo').value.trim() || 'F001';
                const name = document.getElementById('rb2-pm-name').value.trim() || `${cat}s`;
                const data = {
                    fabNo,
                    name,
                    category: cat,
                    status: document.getElementById('rb2-pm-status').value,
                    revision: document.getElementById('rb2-pm-rev').value.trim() || '0',
                    finish: finSel.value,
                    customFinish: document.getElementById('rb2-pm-customFinish').value.trim(),
                    description: document.getElementById('rb2-pm-desc').value.trim() || `${name.toUpperCase()} DETAILS`,
                    drawingLog: document.getElementById('rb2-pm-log').value.trim() || 'FOR FABRICATION',
                    notes: document.getElementById('rb2-pm-notes').value.trim(),
                    needFBOM: document.getElementById('rb2-pm-fbom').checked
                };

                if (mode === 'create') {
                    await this.store.addPackage(job.id, { ...data, activate: true });
                    this.showToast(`Created & opened ${data.fabNo} — ${data.name}`);
                } else {
                    await this.store.updatePackageMeta(job.id, pkg.id, data);
                    this.showToast(`Updated package ${data.fabNo}`);
                }
                modal.classList.add('hidden');
                const mgrModal = document.getElementById('rb2-manager-modal');
                if (mgrModal && !mgrModal.classList.contains('hidden')) {
                    this.renderManagerModal();
                }
            });

            modal.classList.remove('hidden');
        }

        async openRevisionsModal() {
            await this.store.saveCurrentPackage({ silent: true, skipCloud: true });
            document.getElementById('rb2-revisions-modal').classList.remove('hidden');
            this.renderRevisionsModal();
        }

        renderRevisionsModal() {
            const body = document.getElementById('rb2-revisions-body');
            const job = this.store.getActiveJob();
            const pkg = this.store.getActivePackage();
            if (!body || !job || !pkg) return;

            const revs = pkg.revisions || [];
            body.innerHTML = `
                <div style="font-size:0.82rem;color:var(--text-dim);margin-bottom:12px;">
                    Active Package: <strong style="color:#fff;">${esc(job.jobNo)} / ${esc(pkg.fabNo)} — ${esc(pkg.name)}</strong> (Rev ${esc(pkg.revision)})
                </div>
                <div style="display:flex;gap:8px;">
                    <input type="text" id="rb2-rev-label-input" class="rb2-search-input" value="Rev ${esc(pkg.revision)} - Checkpoint" placeholder="Snapshot label (e.g. Rev 1 - For Approval)" style="flex:1;" />
                    <button type="button" class="rb2-btn-sm primary" id="rb2-rev-create-btn">
                        <i data-lucide="camera" style="width:14px;height:14px;"></i> Save Snapshot
                    </button>
                </div>
                <div class="rb2-rev-list">
                    ${revs.length === 0
                        ? `<div style="padding:24px;text-align:center;color:var(--text-dim);font-size:0.82rem;border:1px dashed var(--border-color);border-radius:8px;">No revision snapshots yet. Save a checkpoint before making major changes or issuing submittals.</div>`
                        : revs.map(r => `
                            <div class="rb2-rev-item">
                                <div class="rb2-rev-info">
                                    <div class="rb2-rev-label">${esc(r.label)}</div>
                                    <div class="rb2-rev-meta">${fmtTime(r.savedAt)} • Rev ${esc(r.revision)} • ${r.setCount || 0} sets (Qty ${r.totalQty || 0})</div>
                                </div>
                                <div style="display:flex;gap:6px;flex-shrink:0;">
                                    <button type="button" class="rb2-btn-sm amber rb2-rev-restore" data-rev-id="${esc(r.id)}">Restore</button>
                                    <button type="button" class="rb2-btn-sm danger rb2-rev-delete" data-rev-id="${esc(r.id)}">&times;</button>
                                </div>
                            </div>
                        `).join('')
                    }
                </div>
            `;

            document.getElementById('rb2-rev-create-btn').addEventListener('click', async () => {
                const label = document.getElementById('rb2-rev-label-input').value.trim();
                await this.store.createSnapshot(label);
                this.renderRevisionsModal();
                this.showToast('Revision snapshot saved');
            });

            body.querySelectorAll('.rb2-rev-restore').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const id = btn.getAttribute('data-rev-id');
                    if (!confirm('Restore this revision snapshot? Your current state will be auto-backed up first.')) return;
                    await this.store.restoreSnapshot(id);
                    this.renderRevisionsModal();
                    this.showToast('Snapshot restored (auto-backup saved)');
                });
            });

            body.querySelectorAll('.rb2-rev-delete').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const id = btn.getAttribute('data-rev-id');
                    await this.store.deleteSnapshot(id);
                    this.renderRevisionsModal();
                    this.showToast('Snapshot deleted');
                });
            });

            if (global.lucide) global.lucide.createIcons();
        }

        openCloudModal() {
            document.getElementById('rb2-cloud-modal').classList.remove('hidden');
            this.renderCloudModal();
        }

        renderCloudModal(feedback = null) {
            const body = document.getElementById('rb2-cloud-body');
            if (!body) return;
            const cfg = this.store.cloud.config || { enabled: false, workspaceId: 'qiw-detailing', autoSync: true, firebaseConfig: null };
            const configStr = cfg.firebaseConfig ? JSON.stringify(cfg.firebaseConfig, null, 2) : '';

            body.innerHTML = `
                <div class="rb2-cloud-alert info">
                    <strong>Offline-First + Optional Cloud Sync:</strong> All Jobs and Multi-Rail Packages are automatically saved locally in your browser (IndexedDB) and can be exported as <code>.qiwproj.json</code> files anytime. Connect a <strong>separate Firebase project</strong> below to sync Jobs across computers.
                </div>
                <div class="rb2-cloud-alert warn">
                    <strong>v1.0 Protection Active:</strong> Connecting to <code>qiw-rail-builder</code> (Rail Builder v1.0) is blocked by design so your existing website and data can never be modified.
                </div>
                ${feedback ? `<div class="rb2-cloud-alert ${feedback.type}">${esc(feedback.message)}</div>` : ''}

                <div class="rb2-form-grid cols-2">
                    <div class="rb2-field">
                        <label>Team / Workspace ID</label>
                        <input type="text" id="rb2-cl-workspace" value="${esc(cfg.workspaceId || 'qiw-detailing')}" placeholder="e.g. qiw-detailing" />
                    </div>
                    <div class="rb2-field" style="justify-content:flex-end;">
                        <label style="display:flex;align-items:center;gap:8px;text-transform:none;font-size:0.82rem;color:#fff;cursor:pointer;padding:8px 0;">
                            <input type="checkbox" id="rb2-cl-autosync"${cfg.autoSync !== false ? ' checked' : ''} style="accent-color:var(--accent-primary);" />
                            Auto-sync Jobs to Cloud on save
                        </label>
                    </div>
                    <div class="rb2-field span-2">
                        <label>Firebase Web App Config (JSON from Firebase Console → Project Settings)</label>
                        <textarea id="rb2-cl-json" rows="7" style="font-family:'JetBrains Mono',monospace;font-size:0.75rem;" placeholder='{\n  "apiKey": "...",\n  "authDomain": "rail-builder-2.firebaseapp.com",\n  "projectId": "rail-builder-2",\n  "storageBucket": "...",\n  "messagingSenderId": "...",\n  "appId": "..."\n}'>${esc(configStr)}</textarea>
                    </div>
                </div>

                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border-color);">
                    <div style="display:flex;gap:8px;">
                        ${this.store.cloud.isEnabled() ? `<button type="button" class="rb2-btn-sm danger" id="rb2-cl-disconnect">Disconnect</button>` : ''}
                        <button type="button" class="rb2-btn-sm" id="rb2-cl-test">Test & Save Config</button>
                    </div>
                    <div style="display:flex;gap:8px;">
                        <button type="button" class="rb2-btn-sm primary" id="rb2-cl-sync-now"${this.store.cloud.isEnabled() ? '' : ' disabled style="opacity:0.5;cursor:not-allowed;"'}>
                            <i data-lucide="refresh-cw" style="width:13px;height:13px;"></i> Sync Now
                        </button>
                    </div>
                </div>
            `;

            const parseConfig = () => {
                const raw = document.getElementById('rb2-cl-json').value.trim();
                if (!raw) throw new Error('Paste your Firebase web config JSON first.');
                // Allow users to paste either strict JSON or JS object snippet from Firebase console
                let cleaned = raw
                    .replace(/^(?:const|let|var)\s+\w+\s*=\s*/, '')
                    .replace(/;\s*$/, '');
                let parsed;
                try {
                    parsed = JSON.parse(cleaned);
                } catch {
                    // Try quoting unquoted JS keys safely
                    const jsonified = cleaned
                        .replace(/(['"])?([a-zA-Z0-9_]+)(['"])?\s*:/g, '"$2":')
                        .replace(/'/g, '"')
                        .replace(/,\s*}/g, '}');
                    parsed = JSON.parse(jsonified);
                }
                if (!parsed || !parsed.projectId || !parsed.apiKey) {
                    throw new Error('Config must include at least "apiKey" and "projectId".');
                }
                return parsed;
            };

            document.getElementById('rb2-cl-test').addEventListener('click', async () => {
                try {
                    const firebaseConfig = parseConfig();
                    const workspaceId = document.getElementById('rb2-cl-workspace').value.trim() || 'qiw-detailing';
                    const autoSync = document.getElementById('rb2-cl-autosync').checked;
                    this.store.cloud.saveConfig({ enabled: true, workspaceId, autoSync, firebaseConfig });
                    this.renderCloudModal({ type: 'info', message: 'Testing connection to Firestore...' });
                    const res = await this.store.cloud.testConnection();
                    this.renderTopbar();
                    this.renderCloudModal({
                        type: 'success',
                        message: `Connected to "${firebaseConfig.projectId}" (workspace "${workspaceId}"). Found ${res.remoteJobCount} remote Job(s). Click "Sync Now" to merge.`
                    });
                } catch (err) {
                    this.renderCloudModal({ type: 'error', message: err.message || String(err) });
                }
            });

            const syncBtn = document.getElementById('rb2-cl-sync-now');
            if (syncBtn && this.store.cloud.isEnabled()) {
                syncBtn.addEventListener('click', async () => {
                    try {
                        this.renderCloudModal({ type: 'info', message: 'Syncing Jobs with Firestore...' });
                        const res = await this.store.syncWithCloud();
                        this.renderTopbar();
                        this.renderCloudModal({
                            type: 'success',
                            message: `Sync complete! Pulled ${res.pulledCount} job(s), pushed ${res.pushedCount} job(s). Total: ${res.totalJobs} job(s).`
                        });
                        this.showToast('Cloud sync complete');
                    } catch (err) {
                        this.renderCloudModal({ type: 'error', message: `Sync failed: ${err.message}` });
                    }
                });
            }

            const discBtn = document.getElementById('rb2-cl-disconnect');
            if (discBtn) {
                discBtn.addEventListener('click', () => {
                    this.store.cloud.saveConfig(null);
                    this.renderTopbar();
                    this.renderCloudModal({ type: 'info', message: 'Disconnected from Cloud Sync. Your local Jobs remain safely stored in this browser.' });
                });
            }

            if (global.lucide) global.lucide.createIcons();
        }

        // ============================================================
        // PC FOLDER AUTO-SAVE + STARTUP PICKER + CLOSE SAVE PROMPT
        // ============================================================

        bindBeforeUnloadGuard() {
            window.addEventListener('beforeunload', (e) => {
                // If the user already selected a PC save folder, or explicitly answered "No" to saving on PC, allow silent close
                if (this.pcDirHandle || this.userDeclinedPcSaveOnClose) {
                    return;
                }
                // Keep browser IndexedDB up to date right away
                try {
                    this.store.saveCurrentPackage({ silent: true, skipCloud: true });
                } catch {}
                // Trigger browser leave-site prompt AND show our "Do you want to save this job?" modal if they stay
                e.preventDefault();
                e.returnValue = '';
                setTimeout(() => {
                    this.openCloseSaveModal();
                }, 60);
            });
        }

        getActiveJobFilename() {
            const job = this.store.getActiveJob();
            const jNo = sanitizeFilename(job ? (job.jobNo || 'JOB') : 'JOB');
            const jName = sanitizeFilename(job ? (job.jobName || 'GuardRail') : 'GuardRail');
            return `${jNo}_${jName}.qiwproj.json`;
        }

        schedulePcFolderWrite() {
            if (!this.pcDirHandle) return;
            clearTimeout(this.pcWriteTimer);
            this.pcWriteTimer = setTimeout(() => {
                this.writeActiveJobToPcFolder({ silent: true });
            }, 400);
        }

        async writeActiveJobToPcFolder(opts = {}) {
            if (!this.pcDirHandle) return false;
            try {
                const job = this.store.getActiveJob();
                if (!job) return false;
                if (typeof this.pcDirHandle.queryPermission === 'function') {
                    const perm = await this.pcDirHandle.queryPermission({ mode: 'readwrite' });
                    if (perm !== 'granted') {
                        if (!opts.silent && typeof this.pcDirHandle.requestPermission === 'function') {
                            const req = await this.pcDirHandle.requestPermission({ mode: 'readwrite' });
                            if (req !== 'granted') return false;
                        } else {
                            return false;
                        }
                    }
                }
                const payload = await this.store.exportJobToJSON(job.id);
                if (!payload) return false;
                const fileName = this.getActiveJobFilename();
                const fileHandle = await this.pcDirHandle.getFileHandle(fileName, { create: true });
                const writable = await fileHandle.createWritable();
                await writable.write(JSON.stringify(payload, null, 2));
                await writable.close();
                if (!opts.silent) {
                    this.showToast(`Saved "${fileName}" to PC folder "${this.pcFolderName || this.pcDirHandle.name}"`);
                }
                return true;
            } catch (err) {
                console.warn('[PC Folder Save] Failed to write file:', err);
                if (!opts.silent) {
                    this.showToast(`Could not write to PC folder: ${err.message || err}`, true);
                }
                return false;
            }
        }

        async pickPcSaveFolderAndSave() {
            // Primary path: Chrome/Edge File System Access API (pick a folder on PC / shared drive)
            if (typeof window.showDirectoryPicker === 'function') {
                try {
                    const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
                    if (!dirHandle) return { ok: false, cancelled: true };
                    this.pcDirHandle = dirHandle;
                    this.pcFolderName = dirHandle.name || 'Selected Folder';
                    this.savedPcDirHandle = dirHandle;
                    this.userDeclinedPcSaveOnClose = false;
                    await savePcDirHandle(dirHandle);
                    this.renderTopbar();
                    const wrote = await this.writeActiveJobToPcFolder({ silent: false });
                    return { ok: wrote, folderName: this.pcFolderName };
                } catch (err) {
                    if (err && err.name === 'AbortError') {
                        return { ok: false, cancelled: true };
                    }
                    console.warn('[PC Folder Save] showDirectoryPicker failed, trying Save File dialog:', err);
                }
            }
            // Fallback 1: showSaveFilePicker (pick any location + filename on PC)
            const job = this.store.getActiveJob();
            if (!job) return { ok: false };
            const payload = await this.store.exportJobToJSON(job.id);
            const fileName = this.getActiveJobFilename();
            if (typeof window.showSaveFilePicker === 'function') {
                try {
                    const fileHandle = await window.showSaveFilePicker({
                        suggestedName: fileName,
                        types: [{ description: 'QIW Guard Rail Project (.qiwproj.json)', accept: { 'application/json': ['.qiwproj.json', '.json'] } }]
                    });
                    const writable = await fileHandle.createWritable();
                    await writable.write(JSON.stringify(payload, null, 2));
                    await writable.close();
                    this.userDeclinedPcSaveOnClose = true;
                    this.showToast(`Saved "${fileHandle.name || fileName}" to your PC!`);
                    return { ok: true, folderName: fileHandle.name || fileName };
                } catch (err) {
                    if (err && err.name === 'AbortError') {
                        return { ok: false, cancelled: true };
                    }
                }
            }
            // Fallback 2: Standard browser download to Downloads folder
            downloadJSONFile(fileName, payload);
            this.userDeclinedPcSaveOnClose = true;
            this.showToast(`Downloaded "${fileName}" to your PC!`);
            return { ok: true, folderName: fileName };
        }

        async openStartupFolderPrompt(isManualOpen = false) {
            const modal = document.getElementById('rb2-pcfolder-startup-modal');
            const titleEl = document.getElementById('rb2-pcfolder-modal-title');
            const body = document.getElementById('rb2-pcfolder-startup-body');
            if (!modal || !body) return;

            if (!this.savedPcDirHandle) {
                this.savedPcDirHandle = await loadSavedPcDirHandle();
            }
            const job = this.store.getActiveJob();
            const fileNamePreview = this.getActiveJobFilename();
            const isLinked = !!this.pcDirHandle;

            if (titleEl) {
                titleEl.textContent = isLinked
                    ? `PC Save Folder: ${this.pcFolderName || this.pcDirHandle.name}`
                    : 'Select Save Folder on Your PC';
            }

            if (isLinked) {
                body.innerHTML = `
                    <div style="display:flex; flex-direction:column; gap:14px;">
                        <div style="padding:12px 14px; background:rgba(16,185,129,0.1); border:1px solid rgba(16,185,129,0.35); border-radius:8px; color:#a7f3d0; font-size:13px;">
                            <div style="font-weight:700; margin-bottom:4px;">Connected Folder: ${esc(this.pcFolderName || this.pcDirHandle.name)}</div>
                            <div style="font-size:12px; color:#cbd5e1;">Your active job automatically saves as <code>${esc(fileNamePreview)}</code> inside this folder (and in browser storage).</div>
                        </div>
                        <div style="display:flex; gap:8px; flex-wrap:wrap;">
                            <button type="button" class="rb2-btn-sm primary" id="rb2-pc-save-now" style="flex:1; padding:10px 12px;">
                                <i data-lucide="save" style="width:14px;height:14px;"></i> Save Now to Folder
                            </button>
                            <button type="button" class="rb2-btn-sm" id="rb2-pc-change-folder" style="flex:1; padding:10px 12px;">
                                <i data-lucide="folder-open" style="width:14px;height:14px;"></i> Change Folder
                            </button>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; padding-top:8px; border-top:1px solid rgba(255,255,255,0.08);">
                            <button type="button" class="rb2-btn-sm danger" id="rb2-pc-disconnect-folder">Disconnect Folder</button>
                            <button type="button" class="rb2-btn-sm" id="rb2-pc-done-btn">Done</button>
                        </div>
                    </div>
                `;
                modal.classList.remove('hidden');
                if (global.lucide) global.lucide.createIcons();

                document.getElementById('rb2-pc-save-now').addEventListener('click', async () => {
                    await this.writeActiveJobToPcFolder({ silent: false });
                });
                document.getElementById('rb2-pc-change-folder').addEventListener('click', async () => {
                    const res = await this.pickPcSaveFolderAndSave();
                    if (res && res.ok) {
                        modal.classList.add('hidden');
                    }
                });
                document.getElementById('rb2-pc-disconnect-folder').addEventListener('click', async () => {
                    this.pcDirHandle = null;
                    this.pcFolderName = null;
                    this.savedPcDirHandle = null;
                    await savePcDirHandle(null);
                    this.renderTopbar();
                    modal.classList.add('hidden');
                    this.showToast('Disconnected PC folder. Saving in browser storage.');
                });
                document.getElementById('rb2-pc-done-btn').addEventListener('click', () => {
                    modal.classList.add('hidden');
                });
                return;
            }

            const hasPrev = !!(this.savedPcDirHandle && this.savedPcDirHandle.name);
            body.innerHTML = `
                <div style="display:flex; flex-direction:column; gap:14px;">
                    <p style="margin:0; font-size:13px; color:#cbd5e1; line-height:1.5;">
                        Choose a folder on your PC (or shared network drive) where you want to save and share this job.
                        Your work will automatically save as <code>${esc(fileNamePreview)}</code> inside that folder.
                    </p>
                    ${hasPrev ? `
                        <button type="button" class="rb2-btn-sm primary" id="rb2-startup-reconnect-btn" style="width:100%; padding:11px 14px; font-size:13px; justify-content:center; background:rgba(16,185,129,0.2); border-color:rgba(16,185,129,0.5); color:#6ee7b7;">
                            <i data-lucide="folder-check" style="width:15px;height:15px;"></i> Reconnect Previous Folder: "${esc(this.savedPcDirHandle.name)}"
                        </button>
                    ` : ''}
                    <button type="button" class="rb2-btn-sm primary" id="rb2-startup-pick-btn" style="width:100%; padding:11px 14px; font-size:13px; justify-content:center;">
                        <i data-lucide="folder-open" style="width:15px;height:15px;"></i> Select Folder on PC
                    </button>
                    <button type="button" class="rb2-btn-sm" id="rb2-startup-skip-btn" style="width:100%; padding:9px 14px; justify-content:center;">
                        ${isManualOpen ? 'Keep Browser Save Only (For Now)' : 'Skip for Now (Save in Browser)'}
                    </button>
                    <div style="font-size:11px; color:#8c9ba5; line-height:1.4;">
                        If you skip now, we will ask whether you want to save this job to your PC when you close the site.
                    </div>
                </div>
            `;
            modal.classList.remove('hidden');
            if (global.lucide) global.lucide.createIcons();

            const reconBtn = document.getElementById('rb2-startup-reconnect-btn');
            if (reconBtn && this.savedPcDirHandle) {
                reconBtn.addEventListener('click', async () => {
                    try {
                        let perm = 'granted';
                        if (typeof this.savedPcDirHandle.requestPermission === 'function') {
                            perm = await this.savedPcDirHandle.requestPermission({ mode: 'readwrite' });
                        }
                        if (perm === 'granted') {
                            this.pcDirHandle = this.savedPcDirHandle;
                            this.pcFolderName = this.savedPcDirHandle.name || 'Saved Folder';
                            this.userDeclinedPcSaveOnClose = false;
                            this.renderTopbar();
                            await this.writeActiveJobToPcFolder({ silent: false });
                            modal.classList.add('hidden');
                        } else {
                            this.showToast('Folder permission was not granted. Please pick a folder.', true);
                        }
                    } catch (err) {
                        this.showToast('Could not reconnect previous folder. Please select a folder again.', true);
                    }
                });
            }

            document.getElementById('rb2-startup-pick-btn').addEventListener('click', async () => {
                const res = await this.pickPcSaveFolderAndSave();
                if (res && res.ok) {
                    modal.classList.add('hidden');
                }
            });

            document.getElementById('rb2-startup-skip-btn').addEventListener('click', () => {
                modal.classList.add('hidden');
            });
        }

        async handleExplicitExitRequest() {
            if (this.pcDirHandle) {
                await this.store.saveCurrentPackage({ silent: true });
                await this.writeActiveJobToPcFolder({ silent: false });
                this.showToast(`All changes saved to "${this.pcFolderName}". You can safely close this tab.`);
                return;
            }
            this.openCloseSaveModal();
        }

        openCloseSaveModal() {
            const modal = document.getElementById('rb2-close-save-modal');
            const body = document.getElementById('rb2-close-save-body');
            if (!modal || !body) return;

            const job = this.store.getActiveJob();
            const jobLabel = job ? `${job.jobNo || 'JOB'} — ${job.jobName || 'Untitled Job'}` : 'Current Job';
            const fileNamePreview = this.getActiveJobFilename();

            body.innerHTML = `
                <div style="display:flex; flex-direction:column; gap:14px;">
                    <div style="font-size:14px; font-weight:700; color:#f8fafc;">
                        Do you want to save this job to your PC?
                    </div>
                    <p style="margin:0; font-size:13px; color:#cbd5e1; line-height:1.5;">
                        Active Job: <strong style="color:#7dd3fc;">${esc(jobLabel)}</strong><br>
                        You haven't selected a PC folder yet. Select <strong>Yes</strong> to choose the folder/location on your PC to save <code>${esc(fileNamePreview)}</code>, or <strong>No</strong> to keep saving in this browser as usual.
                    </p>
                    <div style="display:flex; gap:10px; margin-top:4px;">
                        <button type="button" class="rb2-btn-sm primary" id="rb2-close-yes-btn" style="flex:1; padding:11px 14px; font-size:13px; justify-content:center;">
                            <i data-lucide="folder-down" style="width:15px;height:15px;"></i> Yes — Choose Location
                        </button>
                        <button type="button" class="rb2-btn-sm" id="rb2-close-no-btn" style="flex:1; padding:11px 14px; font-size:13px; justify-content:center;">
                            <i data-lucide="check" style="width:15px;height:15px;"></i> No — Browser Save Only
                        </button>
                    </div>
                </div>
            `;
            modal.classList.remove('hidden');
            if (global.lucide) global.lucide.createIcons();

            document.getElementById('rb2-close-yes-btn').addEventListener('click', async () => {
                const res = await this.pickPcSaveFolderAndSave();
                if (res && res.ok) {
                    modal.classList.add('hidden');
                    this.showToast(`Job saved to "${res.folderName}"! You can now safely close this tab.`);
                }
            });

            document.getElementById('rb2-close-no-btn').addEventListener('click', async () => {
                await this.store.saveCurrentPackage({ silent: false });
                this.userDeclinedPcSaveOnClose = true;
                modal.classList.add('hidden');
                this.showToast('Saved in browser storage (as usual). You can now close this tab.');
            });
        }
    }

    global.RB2ProjectManagerUI = ProjectManagerUI;
})(window);
