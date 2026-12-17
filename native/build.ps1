# Compila el motor CUDA de Sotavento (native/build/lbm_cuda.exe).
# Uso: powershell -ExecutionPolicy Bypass -File build.ps1

Set-Location $PSScriptRoot

$vcvars = 'D:\CPPTOOLS\Xml\VC\Auxiliary\Build\vcvars64.bat'
$command = 'call ' + $vcvars + ' && cmake -S . -B build -G Ninja && cmake --build build'

cmd /c $command
exit $LASTEXITCODE
