{ pkgs }:
pkgs.stdenvNoCC.mkDerivation {
  pname = "pi-antigravity-thin-client";
  version = "0.6.0";
  src = pkgs.fetchFromGitHub {
    owner = "patlux";
    repo = "pi-antigravity-thin-client";
    rev = "0859a19f8fa933469261ca1cca801ae9a5b186f4";
    hash = "sha256-iO+f/yfQ/w2eR/ARDaLjzBShOA9IyPFgCXzIM8aoZvk=";
  };
  patches = [ ./pi-antigravity-thin-client-auto-approval.patch ];
  nativeBuildInputs = [ pkgs.nodejs ];
  doCheck = true;
  checkPhase = ''
    node --experimental-strip-types --import ${../../test/pi-host-test-support.ts} \
      ${../../test/pi-antigravity-auto-approval.offline.ts} .
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -R package.json src assets LICENSE "$out/"
    runHook postInstall
  '';
}
