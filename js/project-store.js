/**
 * QIW Rail Builder 2.0 - Job, Multi-Rail Package & Cloud Sync Store
 *
 * Hierarchy:
 *   Job (Job No, Job Name, GC, Address, City/State, Drawn By, Checked By, Status, Notes)
 *     └── Fab Packages[] (Fab No, Name, Category, Finish, Revision, Description, Drawing Log, Status, CAD State)
 *           ├── state.balconyWizardState (Rail Sets[], returns, base plates, loose posts)
 *           ├── state.customDimensionsList
 *           ├── state.advanceFeatures
 *           └── revisions[] (Named revision snapshots)
 *
 * Persistence:
 *   - Offline-first IndexedDB (`qiw_rail_builder_v2_db`) with localStorage fallback
 *   - .qiwproj.json export / import (single Job or full workspace backup)
 *   - Optional Firebase Firestore Cloud Sync (strictly isolated from v1.0 `qiw-rail-builder`)
 */
(function (global) {
    'use strict';

    const DB_NAME = 'qiw_guard_rail_stairs_db';
    const DB_VERSION = 1;
    const STORE_JOBS = 'jobs';
    const LS_ACTIVE_KEY = 'qiw_grs_active_ref';
    const LS_CLOUD_CFG_KEY = 'qiw_grs_cloud_config';
    const LS_FALLBACK_JOBS_KEY = 'qiw_grs_jobs_fallback';

    // Safety guard: never allow Rail Builder 2.0 to write into the v1.0 Firebase project
    const BLOCKED_V1_PROJECTS = new Set(['qiw-rail-builder']);

    const JOB_STATUSES = [
        'In Progress',
        'For Approval',
        'Revise & Resubmit',
        'For Fabrication',
        'Completed',
        'On Hold'
    ];

    const PACKAGE_STATUSES = [
        'Draft',
        'For Approval',
        'Revise & Resubmit',
        'For Fabrication',
        'Released'
    ];

    const PACKAGE_CATEGORIES = [
        'Balcony Rail',
        'Patio Rail',
        'Guard Rail',
        'Extra Front Rail',
        'Roof / SkyDeck Rail',
        'Pool Rail',
        'Custom Rail Package'
    ];

    function generateId(prefix) {
        const rand = Math.random().toString(36).slice(2, 8);
        return `${prefix}_${Date.now()}_${rand}`;
    }

    function deepClone(obj) {
        if (obj === undefined || obj === null) return obj;
        return JSON.parse(JSON.stringify(obj));
    }

    function nowISO() {
        return new Date().toISOString();
    }

    function createBlankPackageState(bridge) {
        if (bridge && typeof bridge.createDefaultState === 'function') {
            return deepClone(bridge.createDefaultState());
        }
        return {
            balconyWizardState: null,
            customDimensionsList: [],
            advanceFeatures: {
                extra6: true,
                freeEnd4: false,
                loosePostMode: false
            }
        };
    }

    function createPackageModel(overrides = {}, bridge = null) {
        const ts = nowISO();
        const fabNo = (overrides.fabNo || 'F100').trim();
        const name = (overrides.name || 'Stair Guard Rails').trim();
        return {
            id: overrides.id || generateId('pkg'),
            fabNo,
            name,
            category: overrides.category || 'Guard Rail',
            description: overrides.description || `${name.toUpperCase()} DETAILS`,
            drawingLog: overrides.drawingLog || 'FOR FABRICATION',
            revision: overrides.revision !== undefined ? String(overrides.revision) : '0',
            finish: overrides.finish || 'primer',
            customFinish: overrides.customFinish || '',
            needFBOM: overrides.needFBOM !== undefined ? !!overrides.needFBOM : true,
            status: overrides.status || 'Draft',
            notes: overrides.notes || '',
            createdAt: overrides.createdAt || ts,
            updatedAt: overrides.updatedAt || ts,
            state: overrides.state ? deepClone(overrides.state) : createBlankPackageState(bridge),
            revisions: Array.isArray(overrides.revisions) ? deepClone(overrides.revisions) : []
        };
    }

    function createJobModel(overrides = {}, bridge = null) {
        const ts = nowISO();
        const initialPkg = overrides.packages && overrides.packages.length > 0
            ? overrides.packages.map(p => createPackageModel(p, bridge))
            : [createPackageModel({
                fabNo: overrides.initialFabNo || 'F100',
                name: overrides.initialPkgName || 'Stair Guard Rails',
                category: overrides.initialPkgCategory || 'Guard Rail',
                description: overrides.initialDescription || 'STAIR GUARD RAIL DETAILS',
                state: overrides.initialState || undefined
            }, bridge)];

        const activePackageId = overrides.activePackageId && initialPkg.some(p => p.id === overrides.activePackageId)
            ? overrides.activePackageId
            : initialPkg[0].id;

        return {
            schemaVersion: 2,
            id: overrides.id || generateId('job'),
            jobNo: (overrides.jobNo || 'J-303').trim(),
            jobName: (overrides.jobName || 'NEW RAILING PROJECT').trim(),
            gc: (overrides.gc || 'APEX BUILDERS').trim(),
            address: (overrides.address || '123 STEEL WAY').trim(),
            cityState: (overrides.cityState || 'HOUSTON, TX').trim(),
            drawnBy: (overrides.drawnBy || 'ENG').trim(),
            checkedBy: (overrides.checkedBy || 'QIW').trim(),
            status: overrides.status || 'In Progress',
            notes: overrides.notes || '',
            createdAt: overrides.createdAt || ts,
            updatedAt: overrides.updatedAt || ts,
            lastCloudSyncAt: overrides.lastCloudSyncAt || null,
            activePackageId,
            packages: initialPkg
        };
    }

    // --- IndexedDB Layer ---
    class LocalIDB {
        constructor() {
            this.dbPromise = null;
            this.useFallback = false;
        }

        open() {
            if (this.useFallback || typeof indexedDB === 'undefined') {
                this.useFallback = true;
                return Promise.resolve(null);
            }
            if (this.dbPromise) return this.dbPromise;
            this.dbPromise = new Promise((resolve) => {
                try {
                    const req = indexedDB.open(DB_NAME, DB_VERSION);
                    req.onupgradeneeded = (e) => {
                        const db = e.target.result;
                        if (!db.objectStoreNames.contains(STORE_JOBS)) {
                            const store = db.createObjectStore(STORE_JOBS, { keyPath: 'id' });
                            store.createIndex('updatedAt', 'updatedAt', { unique: false });
                        }
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => {
                        console.warn('[RB2 Store] IndexedDB open failed, falling back to localStorage.', req.error);
                        this.useFallback = true;
                        resolve(null);
                    };
                } catch (err) {
                    console.warn('[RB2 Store] IndexedDB unavailable, falling back to localStorage.', err);
                    this.useFallback = true;
                    resolve(null);
                }
            });
            return this.dbPromise;
        }

        async getAllJobs() {
            const db = await this.open();
            if (!db) {
                try {
                    const raw = localStorage.getItem(LS_FALLBACK_JOBS_KEY);
                    return raw ? JSON.parse(raw) : [];
                } catch {
                    return [];
                }
            }
            return new Promise((resolve) => {
                const tx = db.transaction(STORE_JOBS, 'readonly');
                const store = tx.objectStore(STORE_JOBS);
                const req = store.getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => resolve([]);
            });
        }

        async putJob(job) {
            const db = await this.open();
            if (!db) {
                const jobs = await this.getAllJobs();
                const idx = jobs.findIndex(j => j.id === job.id);
                if (idx >= 0) jobs[idx] = job; else jobs.push(job);
                localStorage.setItem(LS_FALLBACK_JOBS_KEY, JSON.stringify(jobs));
                return;
            }
            return new Promise((resolve, reject) => {
                const tx = db.transaction(STORE_JOBS, 'readwrite');
                tx.objectStore(STORE_JOBS).put(job);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
        }

        async deleteJob(jobId) {
            const db = await this.open();
            if (!db) {
                const jobs = (await this.getAllJobs()).filter(j => j.id !== jobId);
                localStorage.setItem(LS_FALLBACK_JOBS_KEY, JSON.stringify(jobs));
                return;
            }
            return new Promise((resolve, reject) => {
                const tx = db.transaction(STORE_JOBS, 'readwrite');
                tx.objectStore(STORE_JOBS).delete(jobId);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
        }
    }

    // --- Optional Firebase Cloud Sync Adapter (Dynamic ESM, Isolated from v1.0) ---
    class FirebaseCloudSync {
        constructor() {
            this.config = this.loadConfig();
            this.fbApp = null;
            this.db = null;
            this.fsMod = null;
            this.status = this.config && this.config.enabled ? 'configured' : 'disconnected';
            this.lastError = null;
            this.lastSyncAt = null;
        }

        loadConfig() {
            try {
                const raw = localStorage.getItem(LS_CLOUD_CFG_KEY);
                return raw ? JSON.parse(raw) : null;
            } catch {
                return null;
            }
        }

        saveConfig(cfg) {
            if (cfg && cfg.firebaseConfig && cfg.firebaseConfig.projectId) {
                const pid = String(cfg.firebaseConfig.projectId).trim().toLowerCase();
                if (BLOCKED_V1_PROJECTS.has(pid)) {
                    throw new Error(`Project "${pid}" is the Rail Builder v1.0 production site. Please use a separate Firebase project for Rail Builder 2.0 so v1.0 stays untouched.`);
                }
            }
            this.config = cfg;
            if (cfg) {
                localStorage.setItem(LS_CLOUD_CFG_KEY, JSON.stringify(cfg));
            } else {
                localStorage.removeItem(LS_CLOUD_CFG_KEY);
            }
            this.fbApp = null;
            this.db = null;
            this.status = cfg && cfg.enabled ? 'configured' : 'disconnected';
            this.lastError = null;
        }

        isEnabled() {
            return !!(this.config && this.config.enabled && this.config.firebaseConfig && this.config.firebaseConfig.projectId);
        }

        async ensureConnected() {
            if (!this.isEnabled()) {
                throw new Error('Cloud sync is not configured.');
            }
            const pid = String(this.config.firebaseConfig.projectId || '').trim().toLowerCase();
            if (BLOCKED_V1_PROJECTS.has(pid)) {
                throw new Error(`Blocked: "${pid}" is reserved for Rail Builder v1.0.`);
            }
            if (this.db && this.fsMod) return;

            try {
                const appMod = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js');
                const fsMod = await import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js');
                const appName = `rb2_cloud_${pid}`;
                const existing = appMod.getApps().find(a => a.name === appName);
                this.fbApp = existing || appMod.initializeApp(this.config.firebaseConfig, appName);
                this.db = fsMod.getFirestore(this.fbApp);
                this.fsMod = fsMod;
                this.status = 'connected';
                this.lastError = null;
            } catch (err) {
                this.status = 'error';
                this.lastError = err.message || String(err);
                throw err;
            }
        }

        getCollectionRef() {
            const wsId = (this.config.workspaceId || 'default-team').trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'default-team';
            return this.fsMod.collection(this.db, 'rb2_workspaces', wsId, 'jobs');
        }

        async testConnection() {
            await this.ensureConnected();
            const colRef = this.getCollectionRef();
            const snap = await this.fsMod.getDocs(colRef);
            this.status = 'connected';
            return { ok: true, remoteJobCount: snap.size };
        }

        async pushJob(job) {
            await this.ensureConnected();
            const colRef = this.getCollectionRef();
            const docRef = this.fsMod.doc(colRef, job.id);
            const payload = deepClone(job);
            payload.lastCloudSyncAt = nowISO();
            await this.fsMod.setDoc(docRef, payload, { merge: true });
            this.lastSyncAt = payload.lastCloudSyncAt;
            this.status = 'connected';
            return payload.lastCloudSyncAt;
        }

        async deleteRemoteJob(jobId) {
            if (!this.isEnabled()) return;
            await this.ensureConnected();
            const colRef = this.getCollectionRef();
            const docRef = this.fsMod.doc(colRef, jobId);
            await this.fsMod.deleteDoc(docRef);
        }

        async pullAllJobs() {
            await this.ensureConnected();
            const colRef = this.getCollectionRef();
            const snap = await this.fsMod.getDocs(colRef);
            const remoteJobs = [];
            snap.forEach(docSnap => {
                const data = docSnap.data();
                if (data && data.id) {
                    remoteJobs.push(data);
                }
            });
            this.lastSyncAt = nowISO();
            this.status = 'connected';
            return remoteJobs;
        }
    }

    // --- Main Project Store ---
    class ProjectStore {
        constructor() {
            this.idb = new LocalIDB();
            this.cloud = new FirebaseCloudSync();
            this.jobs = [];
            this.activeJobId = null;
            this.activePackageId = null;
            this.listeners = new Set();
            this.saveStatus = 'saved'; // 'saved' | 'saving' | 'dirty' | 'error'
            this.autosaveTimer = null;
            this.bridge = null;
            this.isSwitching = false;
            this.initialized = false;
        }

        subscribe(fn) {
            this.listeners.add(fn);
            return () => this.listeners.delete(fn);
        }

        emit(eventType = 'change', detail = {}) {
            this.listeners.forEach(fn => {
                try {
                    fn(eventType, detail, this);
                } catch (err) {
                    console.error('[RB2 Store] Listener error:', err);
                }
            });
        }

        async init(bridge) {
            this.bridge = bridge;
            const storedJobs = await this.idb.getAllJobs();
            this.jobs = storedJobs.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));

            if (this.jobs.length === 0) {
                // Bootstrap a first starter Job from the current CAD workspace state
                const initialState = bridge ? bridge.captureState() : createBlankPackageState(bridge);
                const meta = bridge ? bridge.readExportMeta() : {};
                const starterJob = createJobModel({
                    jobNo: meta.jobNo || 'J-303',
                    jobName: meta.jobName || 'QUALITY IRONWORKS PROJECT',
                    gc: meta.gc || 'APEX BUILDERS',
                    address: meta.address || '123 STEEL WAY',
                    cityState: meta.cityState || 'HOUSTON, TX',
                    drawnBy: meta.drawnBy || 'ENG',
                    checkedBy: meta.checkedBy || 'QIW',
                    initialFabNo: meta.fabNo || 'F100',
                    initialPkgName: 'Stair Guard Rails',
                    initialPkgCategory: 'Guard Rail',
                    initialDescription: meta.description || 'STAIR GUARD RAIL DETAILS',
                    initialState
                }, bridge);
                this.jobs.push(starterJob);
                await this.idb.putJob(starterJob);
                this.activeJobId = starterJob.id;
                this.activePackageId = starterJob.packages[0].id;
                this.saveActiveRef();
            } else {
                const ref = this.loadActiveRef();
                const foundJob = (ref && this.jobs.find(j => j.id === ref.jobId)) || this.jobs[0];
                const foundPkg = (ref && foundJob.packages.find(p => p.id === ref.packageId))
                    || foundJob.packages.find(p => p.id === foundJob.activePackageId)
                    || foundJob.packages[0];
                this.activeJobId = foundJob.id;
                this.activePackageId = foundPkg.id;
                this.saveActiveRef();
            }

            this.initialized = true;
            await this.applyActivePackageToCAD();
            this.emit('init');

            // Background cloud pull if auto-sync enabled
            if (this.cloud.isEnabled() && this.cloud.config.autoSync) {
                this.syncWithCloud({ silent: true }).catch(() => {});
            }
        }

        loadActiveRef() {
            try {
                const raw = localStorage.getItem(LS_ACTIVE_KEY);
                return raw ? JSON.parse(raw) : null;
            } catch {
                return null;
            }
        }

        saveActiveRef() {
            try {
                localStorage.setItem(LS_ACTIVE_KEY, JSON.stringify({
                    jobId: this.activeJobId,
                    packageId: this.activePackageId
                }));
            } catch {
                // ignore storage quota errors
            }
        }

        getActiveJob() {
            return this.jobs.find(j => j.id === this.activeJobId) || null;
        }

        getActivePackage() {
            const job = this.getActiveJob();
            if (!job) return null;
            return job.packages.find(p => p.id === this.activePackageId) || job.packages[0] || null;
        }

        getPackageStats(pkg) {
            const sets = pkg?.state?.balconyWizardState?.sets || [];
            let totalQty = 0;
            let totalSheets = 0;
            sets.forEach(s => {
                const q = parseInt(s.quantity, 10) || 1;
                totalQty += q;
                totalSheets += 1;
                if (s.leftReturn) totalSheets += 1;
                if (s.rightReturn) totalSheets += 1;
            });
            return {
                setCount: sets.length,
                totalQty,
                approxSheets: totalSheets
            };
        }

        getJobStats(job) {
            let pkgCount = job.packages.length;
            let totalSets = 0;
            let totalQty = 0;
            job.packages.forEach(p => {
                const st = this.getPackageStats(p);
                totalSets += st.setCount;
                totalQty += st.totalQty;
            });
            return { pkgCount, totalSets, totalQty };
        }

        scheduleAutosave() {
            if (!this.initialized || this.isSwitching) return;
            this.saveStatus = 'dirty';
            this.emit('saveStatus', { status: 'dirty' });
            clearTimeout(this.autosaveTimer);
            this.autosaveTimer = setTimeout(() => {
                this.saveCurrentPackage({ silent: true });
            }, 800);
        }

        async saveCurrentPackage(opts = {}) {
            if (!this.initialized || this.isSwitching) return false;
            const job = this.getActiveJob();
            const pkg = this.getActivePackage();
            if (!job || !pkg) return false;

            clearTimeout(this.autosaveTimer);
            this.saveStatus = 'saving';
            this.emit('saveStatus', { status: 'saving' });

            try {
                if (this.bridge && typeof this.bridge.captureState === 'function') {
                    pkg.state = deepClone(this.bridge.captureState());
                }
                const ts = nowISO();
                pkg.updatedAt = ts;
                job.updatedAt = ts;
                job.activePackageId = pkg.id;

                await this.idb.putJob(job);
                this.sortJobs();
                this.saveStatus = 'saved';
                this.emit('saved', { job, pkg, silent: !!opts.silent });
                this.emit('saveStatus', { status: 'saved' });

                if (this.cloud.isEnabled() && this.cloud.config.autoSync && !opts.skipCloud) {
                    this.cloud.pushJob(job).then(syncTs => {
                        job.lastCloudSyncAt = syncTs;
                        this.idb.putJob(job).catch(() => {});
                        this.emit('cloudSync', { ok: true, job });
                    }).catch(err => {
                        this.emit('cloudSync', { ok: false, error: err.message });
                    });
                }
                return true;
            } catch (err) {
                console.error('[RB2 Store] Save failed:', err);
                this.saveStatus = 'error';
                this.emit('saveStatus', { status: 'error', error: err.message });
                return false;
            }
        }

        sortJobs() {
            this.jobs.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
        }

        async applyActivePackageToCAD() {
            const job = this.getActiveJob();
            const pkg = this.getActivePackage();
            if (!job || !pkg || !this.bridge) return;

            this.isSwitching = true;
            try {
                this.bridge.applyExportMeta(job, pkg);
                if (pkg.state && pkg.state.balconyWizardState) {
                    this.bridge.applyState(deepClone(pkg.state));
                } else {
                    const fresh = createBlankPackageState(this.bridge);
                    pkg.state = deepClone(fresh);
                    this.bridge.applyState(deepClone(fresh));
                }
            } finally {
                this.isSwitching = false;
            }
        }

        async switchTo(jobId, packageId = null) {
            if (this.initialized) {
                await this.saveCurrentPackage({ silent: true, skipCloud: true });
            }
            const job = this.jobs.find(j => j.id === jobId);
            if (!job) return false;

            const pkg = (packageId && job.packages.find(p => p.id === packageId))
                || job.packages.find(p => p.id === job.activePackageId)
                || job.packages[0];
            if (!pkg) return false;

            this.activeJobId = job.id;
            this.activePackageId = pkg.id;
            job.activePackageId = pkg.id;
            this.saveActiveRef();
            await this.idb.putJob(job);
            await this.applyActivePackageToCAD();
            this.emit('switched', { job, pkg });
            return true;
        }

        // --- Job CRUD ---
        async createJob(fields = {}) {
            await this.saveCurrentPackage({ silent: true, skipCloud: true });
            const job = createJobModel(fields, this.bridge);
            this.jobs.unshift(job);
            await this.idb.putJob(job);
            this.activeJobId = job.id;
            this.activePackageId = job.packages[0].id;
            this.saveActiveRef();
            await this.applyActivePackageToCAD();
            this.emit('jobCreated', { job });
            this.triggerAutoCloudPush(job);
            return job;
        }

        async updateJobMeta(jobId, patch = {}) {
            const job = this.jobs.find(j => j.id === jobId);
            if (!job) return null;
            const allowed = ['jobNo', 'jobName', 'gc', 'address', 'cityState', 'drawnBy', 'checkedBy', 'status', 'notes'];
            allowed.forEach(k => {
                if (patch[k] !== undefined) job[k] = String(patch[k]);
            });
            job.updatedAt = nowISO();
            await this.idb.putJob(job);
            if (job.id === this.activeJobId && this.bridge) {
                this.bridge.applyExportMeta(job, this.getActivePackage());
            }
            this.sortJobs();
            this.emit('jobUpdated', { job });
            this.triggerAutoCloudPush(job);
            return job;
        }

        async duplicateJob(jobId) {
            await this.saveCurrentPackage({ silent: true, skipCloud: true });
            const src = this.jobs.find(j => j.id === jobId);
            if (!src) return null;
            const ts = nowISO();
            const clone = deepClone(src);
            clone.id = generateId('job');
            clone.jobName = `${src.jobName} (Copy)`;
            clone.createdAt = ts;
            clone.updatedAt = ts;
            clone.lastCloudSyncAt = null;
            clone.packages = clone.packages.map(p => ({
                ...p,
                id: generateId('pkg'),
                createdAt: ts,
                updatedAt: ts
            }));
            clone.activePackageId = clone.packages[0].id;
            this.jobs.unshift(clone);
            await this.idb.putJob(clone);
            this.emit('jobCreated', { job: clone });
            this.triggerAutoCloudPush(clone);
            return clone;
        }

        async deleteJob(jobId) {
            if (this.jobs.length <= 1) {
                throw new Error('Cannot delete the only remaining Job. Create another Job first.');
            }
            const idx = this.jobs.findIndex(j => j.id === jobId);
            if (idx < 0) return false;
            this.jobs.splice(idx, 1);
            await this.idb.deleteJob(jobId);

            if (this.cloud.isEnabled() && this.cloud.config.autoSync) {
                this.cloud.deleteRemoteJob(jobId).catch(() => {});
            }

            if (this.activeJobId === jobId) {
                const nextJob = this.jobs[0];
                this.activeJobId = nextJob.id;
                this.activePackageId = nextJob.activePackageId || nextJob.packages[0].id;
                this.saveActiveRef();
                await this.applyActivePackageToCAD();
            }
            this.emit('jobDeleted', { jobId });
            return true;
        }

        // --- Package CRUD ---
        async addPackage(jobId, fields = {}) {
            await this.saveCurrentPackage({ silent: true, skipCloud: true });
            const job = this.jobs.find(j => j.id === jobId);
            if (!job) return null;

            // Auto-suggest next Fab No if not given
            let fabNo = fields.fabNo;
            if (!fabNo) {
                const num = job.packages.length + 1;
                fabNo = `F${String(num).padStart(3, '0')}`;
            }

            const pkg = createPackageModel({
                ...fields,
                fabNo
            }, this.bridge);

            job.packages.push(pkg);
            job.updatedAt = nowISO();
            await this.idb.putJob(job);
            this.emit('packageCreated', { job, pkg });
            this.triggerAutoCloudPush(job);

            if (fields.activate !== false) {
                await this.switchTo(job.id, pkg.id);
            }
            return pkg;
        }

        async updatePackageMeta(jobId, pkgId, patch = {}) {
            const job = this.jobs.find(j => j.id === jobId);
            if (!job) return null;
            const pkg = job.packages.find(p => p.id === pkgId);
            if (!pkg) return null;

            const allowed = ['fabNo', 'name', 'category', 'description', 'drawingLog', 'revision', 'finish', 'customFinish', 'needFBOM', 'status', 'notes'];
            allowed.forEach(k => {
                if (patch[k] !== undefined) {
                    pkg[k] = k === 'needFBOM' ? !!patch[k] : String(patch[k]);
                }
            });
            const ts = nowISO();
            pkg.updatedAt = ts;
            job.updatedAt = ts;
            await this.idb.putJob(job);
            if (job.id === this.activeJobId && pkg.id === this.activePackageId && this.bridge) {
                this.bridge.applyExportMeta(job, pkg);
            }
            this.emit('packageUpdated', { job, pkg });
            this.triggerAutoCloudPush(job);
            return pkg;
        }

        async duplicatePackage(jobId, pkgId) {
            await this.saveCurrentPackage({ silent: true, skipCloud: true });
            const job = this.jobs.find(j => j.id === jobId);
            if (!job) return null;
            const src = job.packages.find(p => p.id === pkgId);
            if (!src) return null;

            const ts = nowISO();
            const clone = deepClone(src);
            clone.id = generateId('pkg');
            clone.fabNo = `${src.fabNo}-COPY`;
            clone.name = `${src.name} (Copy)`;
            clone.status = 'Draft';
            clone.createdAt = ts;
            clone.updatedAt = ts;
            clone.revisions = [];
            job.packages.push(clone);
            job.updatedAt = ts;
            await this.idb.putJob(job);
            this.emit('packageCreated', { job, pkg: clone });
            this.triggerAutoCloudPush(job);
            await this.switchTo(job.id, clone.id);
            return clone;
        }

        async deletePackage(jobId, pkgId) {
            const job = this.jobs.find(j => j.id === jobId);
            if (!job) return false;
            if (job.packages.length <= 1) {
                throw new Error('A Job must have at least one Rail Package.');
            }
            const idx = job.packages.findIndex(p => p.id === pkgId);
            if (idx < 0) return false;
            job.packages.splice(idx, 1);
            job.updatedAt = nowISO();

            if (job.activePackageId === pkgId) {
                job.activePackageId = job.packages[0].id;
            }
            await this.idb.putJob(job);

            if (this.activeJobId === jobId && this.activePackageId === pkgId) {
                this.activePackageId = job.packages[0].id;
                this.saveActiveRef();
                await this.applyActivePackageToCAD();
            }
            this.emit('packageDeleted', { job, pkgId });
            this.triggerAutoCloudPush(job);
            return true;
        }

        // --- Revision Snapshots ---
        async createSnapshot(label) {
            await this.saveCurrentPackage({ silent: true, skipCloud: true });
            const job = this.getActiveJob();
            const pkg = this.getActivePackage();
            if (!job || !pkg) return null;

            const stats = this.getPackageStats(pkg);
            const snap = {
                id: generateId('rev'),
                label: (label || `Rev ${pkg.revision} Snapshot`).trim(),
                revision: pkg.revision || '0',
                savedAt: nowISO(),
                setCount: stats.setCount,
                totalQty: stats.totalQty,
                state: deepClone(pkg.state)
            };
            pkg.revisions = pkg.revisions || [];
            pkg.revisions.unshift(snap);
            if (pkg.revisions.length > 30) {
                pkg.revisions = pkg.revisions.slice(0, 30);
            }
            job.updatedAt = nowISO();
            await this.idb.putJob(job);
            this.emit('snapshotCreated', { job, pkg, snap });
            this.triggerAutoCloudPush(job);
            return snap;
        }

        async restoreSnapshot(snapId) {
            const job = this.getActiveJob();
            const pkg = this.getActivePackage();
            if (!job || !pkg || !Array.isArray(pkg.revisions)) return false;

            const snap = pkg.revisions.find(r => r.id === snapId);
            if (!snap) return false;

            // Auto safety backup before restoring
            await this.createSnapshot(`Auto-backup before restoring "${snap.label}"`);

            pkg.state = deepClone(snap.state);
            pkg.updatedAt = nowISO();
            job.updatedAt = pkg.updatedAt;
            await this.idb.putJob(job);
            await this.applyActivePackageToCAD();
            this.emit('snapshotRestored', { job, pkg, snap });
            this.triggerAutoCloudPush(job);
            return true;
        }

        async deleteSnapshot(snapId) {
            const job = this.getActiveJob();
            const pkg = this.getActivePackage();
            if (!job || !pkg || !Array.isArray(pkg.revisions)) return false;
            pkg.revisions = pkg.revisions.filter(r => r.id !== snapId);
            job.updatedAt = nowISO();
            await this.idb.putJob(job);
            this.emit('snapshotDeleted', { job, pkg, snapId });
            this.triggerAutoCloudPush(job);
            return true;
        }

        // --- JSON File Export / Import ---
        async exportJobToJSON(jobId) {
            await this.saveCurrentPackage({ silent: true, skipCloud: true });
            const job = this.jobs.find(j => j.id === jobId);
            if (!job) return null;
            return {
                format: 'QIW_RAIL_BUILDER_2_JOB',
                exportedAt: nowISO(),
                appVersion: '2.0',
                job: deepClone(job)
            };
        }

        async exportWorkspaceBackupJSON() {
            await this.saveCurrentPackage({ silent: true, skipCloud: true });
            return {
                format: 'QIW_RAIL_BUILDER_2_WORKSPACE',
                exportedAt: nowISO(),
                appVersion: '2.0',
                jobs: deepClone(this.jobs)
            };
        }

        async importFromJSON(parsed) {
            if (!parsed || typeof parsed !== 'object') {
                throw new Error('Invalid project file.');
            }
            let incomingJobs = [];
            if (parsed.format === 'QIW_RAIL_BUILDER_2_WORKSPACE' && Array.isArray(parsed.jobs)) {
                incomingJobs = parsed.jobs;
            } else if (parsed.format === 'QIW_RAIL_BUILDER_2_JOB' && parsed.job) {
                incomingJobs = [parsed.job];
            } else if (parsed.schemaVersion === 2 && Array.isArray(parsed.packages)) {
                incomingJobs = [parsed];
            } else {
                throw new Error('Unrecognized file format. Expected a Rail Builder 2.0 (.qiwproj.json) file.');
            }

            const imported = [];
            for (const raw of incomingJobs) {
                const normalized = createJobModel(raw, this.bridge);
                const existingIdx = this.jobs.findIndex(j => j.id === normalized.id);
                if (existingIdx >= 0) {
                    // Preserve existing ID or update if newer; give a fresh copy ID if conflict to avoid data loss
                    normalized.id = generateId('job');
                    normalized.jobName = `${normalized.jobName} (Imported)`;
                }
                normalized.updatedAt = nowISO();
                this.jobs.unshift(normalized);
                await this.idb.putJob(normalized);
                imported.push(normalized);
            }

            if (imported.length > 0) {
                await this.switchTo(imported[0].id, imported[0].packages[0].id);
            }
            this.emit('imported', { count: imported.length, jobs: imported });
            return imported;
        }

        // --- Cloud Sync Helpers ---
        triggerAutoCloudPush(job) {
            if (this.cloud.isEnabled() && this.cloud.config.autoSync && job) {
                this.cloud.pushJob(job).then(syncTs => {
                    job.lastCloudSyncAt = syncTs;
                    this.idb.putJob(job).catch(() => {});
                    this.emit('cloudSync', { ok: true, job });
                }).catch(err => {
                    this.emit('cloudSync', { ok: false, error: err.message });
                });
            }
        }

        async syncWithCloud(opts = {}) {
            if (!this.cloud.isEnabled()) {
                throw new Error('Cloud Sync is not enabled. Configure a Firebase project in Cloud Storage settings first.');
            }
            await this.saveCurrentPackage({ silent: true, skipCloud: true });

            // 1. Pull remote jobs
            const remoteJobs = await this.cloud.pullAllJobs();
            const localById = new Map(this.jobs.map(j => [j.id, j]));
            let pulledCount = 0;
            let pushedCount = 0;

            for (const rJob of remoteJobs) {
                const local = localById.get(rJob.id);
                const remoteTs = new Date(rJob.updatedAt || 0).getTime();
                const localTs = local ? new Date(local.updatedAt || 0).getTime() : -1;
                if (!local || remoteTs > localTs) {
                    const normalized = createJobModel(rJob, this.bridge);
                    normalized.lastCloudSyncAt = nowISO();
                    await this.idb.putJob(normalized);
                    localById.set(normalized.id, normalized);
                    pulledCount++;
                }
            }

            this.jobs = Array.from(localById.values());
            this.sortJobs();

            // 2. Push local jobs that are newer than remote or not yet on remote
            const remoteById = new Map(remoteJobs.map(j => [j.id, j]));
            for (const lJob of this.jobs) {
                const remote = remoteById.get(lJob.id);
                const localTs = new Date(lJob.updatedAt || 0).getTime();
                const remoteTs = remote ? new Date(remote.updatedAt || 0).getTime() : -1;
                if (!remote || localTs > remoteTs) {
                    const syncTs = await this.cloud.pushJob(lJob);
                    lJob.lastCloudSyncAt = syncTs;
                    await this.idb.putJob(lJob);
                    pushedCount++;
                }
            }

            // Refresh active CAD if active job was updated from cloud
            if (pulledCount > 0 && !opts.skipReload) {
                await this.applyActivePackageToCAD();
            }

            this.emit('cloudSync', { ok: true, pulledCount, pushedCount });
            return { pulledCount, pushedCount, totalJobs: this.jobs.length };
        }
    }

    global.RB2ProjectStore = {
        store: new ProjectStore(),
        JOB_STATUSES,
        PACKAGE_STATUSES,
        PACKAGE_CATEGORIES,
        BLOCKED_V1_PROJECTS,
        createJobModel,
        createPackageModel
    };
})(window);
