# Launch Transcriptor Studio (Backend API + Frontend Dev Server)
$ErrorActionPreference = "Stop"
Write-Host "Starting Transcriptor Studio Backend on http://127.0.0.1:8000 ..." -ForegroundColor Cyan
$backend = Start-Process -FilePath ".\backend\.venv\Scripts\python.exe" `
    -ArgumentList "-m", "uvicorn", "backend.main:app", "--host", "127.0.0.1", "--port", "8000" `
    -PassThru

Write-Host "Starting Transcriptor Studio Frontend on http://localhost:5173 ..." -ForegroundColor Magenta
$frontend = Start-Process -FilePath "npm.cmd" `
    -ArgumentList "run", "dev" `
    -WorkingDirectory ".\frontend" `
    -PassThru

Write-Host ""
Write-Host "Transcriptor Studio is LIVE at http://localhost:5173" -ForegroundColor Green
Write-Host "Press Ctrl+C to stop both servers." -ForegroundColor Gray

try {
    Wait-Process -Id $backend.Id, $frontend.Id
} finally {
    if (!$backend.HasExited) { Stop-Process -Id $backend.Id -Force }
    if (!$frontend.HasExited) { Stop-Process -Id $frontend.Id -Force }
}
