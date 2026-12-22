# Signs a copy of the Store package with a throwaway certificate and installs it,
# for the checks in tests/store. For a build machine that is thrown away
# afterwards: it makes this computer trust the certificate. Run as administrator.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$id = Get-Content "$root\build\store.json" -Raw | ConvertFrom-Json
$built = Get-ChildItem "$root\dist\Galleywright-*-store*.msix" | Select-Object -First 1
$copy = "$root\dist\store-test-signed.msix"
Copy-Item $built.FullName $copy -Force

$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject $id.publisher -CertStoreLocation Cert:\CurrentUser\My
Export-Certificate -Cert $cert -FilePath "$env:TEMP\store-test.cer" | Out-Null
Import-Certificate -FilePath "$env:TEMP\store-test.cer" -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" | Sort-Object FullName | Select-Object -Last 1
& $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $copy
if ($LASTEXITCODE) { throw 'signtool failed' }

Add-AppxPackage $copy
Get-AppxPackage $id.identityName | Format-List Name, Version, PackageFamilyName, InstallLocation, SignatureKind
