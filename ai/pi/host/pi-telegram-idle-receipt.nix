{ fetchurl, stdenvNoCC }:
stdenvNoCC.mkDerivation {
  pname = "pi-telegram-idle-receipt";
  version = "0.60.1";
  src = fetchurl {
    url = "https://registry.npmjs.org/@llblab/pi-telegram/-/pi-telegram-0.60.1.tgz";
    hash = "sha512-HaSWJWyeiGFXwTk/+mMwDXiigq2J9lqokwYdxXwdqf3ADsddlfTO1AqGiiEV+m80DDzeBGtLSqDqDNV/vn5NUQ==";
  };
  sourceRoot = "package";
  patches = [ ./pi-telegram-0.60.1-idle-receipt.patch ];
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -R package.json dist native "$out/"
    runHook postInstall
  '';
}
