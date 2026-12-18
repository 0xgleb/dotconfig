{ pkgs }:
let
  typebox = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@sinclair/typebox/-/typebox-0.34.41.tgz";
    hash = "sha512-6gS8pZzSXdyRHTIqoqSVknxolr1kzfy4/CeDnrzsVz8TTIWUbOBr6gnzOmTYJ3eXQNh4IYHIGi5aIL7sOZ2G/g==";
  };
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "pi-telegram";
  version = "0.60.1";
  src = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@llblab/pi-telegram/-/pi-telegram-0.60.1.tgz";
    hash = "sha512-HaSWJWyeiGFXwTk/+mMwDXiigq2J9lqokwYdxXwdqf3ADsddlfTO1AqGiiEV+m80DDzeBGtLSqDqDNV/vn5NUQ==";
  };
  sourceRoot = "package";
  patches = [ ./pi-telegram-sessions.patch ];
  nativeBuildInputs = [
    pkgs.nodejs
    pkgs.typescript
  ];
  buildPhase = ''
    runHook preBuild
    mkdir -p node_modules/@sinclair/typebox
    tar -xzf ${typebox} --strip-components=1 -C node_modules/@sinclair/typebox \
      --exclude='*.d.ts' --exclude='*.d.mts'
    tsc --noCheck --target es2024 --module nodenext --rewriteRelativeImportExtensions \
      --outDir dist --rootDir . lib/bindings.ts lib/commands.ts lib/delivery.ts lib/lifecycle.ts lib/sync.ts
    runHook postBuild
  '';
  doCheck = true;
  checkPhase = ''
    node ${../../test/pi-telegram-sessions.offline.mjs} .
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -R package.json dist node_modules LICENSE "$out/"
    ${pkgs.lib.optionalString pkgs.stdenv.hostPlatform.isx86_64 ''
      mkdir -p "$out/native/prebuilds"
      cp native/catalog.json "$out/native/"
      cp -R native/prebuilds/${
        if pkgs.stdenv.hostPlatform.isDarwin then "darwin" else "linux"
      }-x64 "$out/native/prebuilds/"
    ''}
    runHook postInstall
  '';
}
