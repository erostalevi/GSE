# Installs GSE for the current user:
#   irm https://raw.githubusercontent.com/erostalevi/GSE/main/install.ps1 | iex
& {
  $ErrorActionPreference = "Stop"
  $repoUrl = if ($env:GSE_REPO) { $env:GSE_REPO } else { "https://github.com/erostalevi/GSE.git" }
  $gseHome = if ($env:GSE_HOME) { $env:GSE_HOME } else { Join-Path $HOME ".gse" }

  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "git is required: https://git-scm.com" }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node 22.18 or newer is required: https://nodejs.org" }
  node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
  if ($LASTEXITCODE -ne 0) { throw "Node 22.18 or newer is required, found $(node --version)" }

  $repo = Join-Path $gseHome "repo"
  if (Test-Path (Join-Path $repo ".git")) {
    git -C $repo fetch --quiet --tags origin
    if ($LASTEXITCODE -ne 0) { throw "could not download GSE" }
    git -C $repo reset --quiet --hard origin/main
  } else {
    New-Item -ItemType Directory -Force $gseHome | Out-Null
    git clone --quiet $repoUrl $repo
  }
  if ($LASTEXITCODE -ne 0) { throw "could not download GSE" }

  $env:GSE_HOME = $gseHome
  node (Join-Path $repo "install.mjs")
  if ($LASTEXITCODE -ne 0) { throw "installation failed" }

  $bin = Join-Path $gseHome "bin"
  # Read and write the raw registry value, so %VARIABLES% in PATH survive.
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $true)
  $userPath = $key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  if (($userPath -split ";") -notcontains $bin) {
    $key.SetValue("Path", "$bin;$userPath", [Microsoft.Win32.RegistryValueKind]::ExpandString)
    Write-Host "Added $bin to your PATH. Open a new terminal (or sign out and in)."
  }
  $key.Close()
}
