@echo off
title QIW GUARD RAIL FOR STAIRS - Local Server
cd /d "%~dp0"
start "" "http://localhost:8096/"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port 8096
pause
