# Compila y ejecuta la prueba de humo de CUDA (Sotavento).
# Uso: powershell -ExecutionPolicy Bypass -File build.ps1

Set-Location $PSScriptRoot

$vcvars = 'D:\CPPTOOLS\Xml\VC\Auxiliary\Build\vcvars64.bat'
$command = 'call ' + $vcvars + ' && cmake -S . -B build -G Ninja && cmake --build build && build\smoke.exe'

cmd /c $command
exit $LASTEXITCODE
