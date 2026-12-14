@echo off
rem ---------------------------------------------------------------------------
rem Windows-Benachrichtigungen fuer wish-tunes.
rem 1. SERVER auf die Adresse des Servers setzen (siehe Gastgeber-Seite).
rem 2. TOKEN aus der Gastgeber-Seite eintragen.
rem 3. Datei doppelklicken. Das minimierte Fenster offen lassen.
rem ---------------------------------------------------------------------------
set "SERVER=http://192.168.1.50:3000"
set "TOKEN=HIER-TOKEN-EINTRAGEN"

powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File "%~dp0notify.ps1" -Server "%SERVER%" -Token "%TOKEN%"
