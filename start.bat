@echo off
title Fake Artist - Lokale Server
cd /d "%~dp0"
echo Fake Artist server wordt gestart...
echo (Codewijzigingen worden automatisch herladen.)
node --watch server.js
pause
