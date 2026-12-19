{ pkgs, piHost }:
let
  hostRoot = "${piHost}/lib/node_modules/pi-monorepo";
  manifest = pkgs.lib.importJSON ../ai/pi/extensions/package.json;
  lock = pkgs.lib.importJSON ../ai/pi/extensions/package-lock.json;
  typecheckPackage = manifest // {
    devDependencies = pkgs.lib.getAttrs [
      "@types/node"
      "typescript"
    ] manifest.devDependencies;
  };
  checkNodeModules = pkgs.importNpmLock.buildNodeModules {
    npmRoot = ../ai/pi/extensions;
    package = typecheckPackage;
    packageLock = lock // {
      packages = lock.packages // {
        "" = lock.packages."" // {
          inherit (typecheckPackage) devDependencies;
        };
      };
    };
    inherit (pkgs) nodejs;
    derivationArgs.npmInstallFlags = "--legacy-peer-deps";
  };
  runtimeNodeModules = pkgs.importNpmLock.buildNodeModules {
    npmRoot = ../ai/pi/extensions;
    inherit (pkgs) nodejs;
    derivationArgs.npmInstallFlags = "--legacy-peer-deps --omit=dev";
  };
  typecheckConfig = pkgs.writeText "pi-host-tsconfig.json" (
    builtins.toJSON {
      extends = "./ai/pi/extensions/tsconfig.json";
      compilerOptions = {
        typeRoots = [ "./ai/pi/extensions/node_modules/@types" ];
        paths = {
          "@earendil-works/pi-coding-agent" = [ "${hostRoot}/dist/index.d.ts" ];
          "@earendil-works/pi-agent-core" = [
            "${hostRoot}/node_modules/@earendil-works/pi-agent-core/dist/index.d.ts"
          ];
          "@earendil-works/pi-ai" = [
            "${hostRoot}/node_modules/@earendil-works/pi-ai/dist/compat.d.ts"
          ];
          "@earendil-works/pi-ai/compat" = [
            "${hostRoot}/node_modules/@earendil-works/pi-ai/dist/compat.d.ts"
          ];
          "@earendil-works/pi-tui" = [
            "${hostRoot}/node_modules/@earendil-works/pi-tui/dist/index.d.ts"
          ];
          typebox = [ "${hostRoot}/node_modules/typebox/build/index.d.mts" ];
        };
      };
    }
  );
  hostSupport = pkgs.writeText "pi-host-test-support.ts" ''
    import { createRequire, registerHooks } from "node:module"

    const hostRoot = ${builtins.toJSON hostRoot}
    const host = createRequire(hostRoot + "/package.json")
    const aliases: Record<string, string> = {
      typebox: host.resolve("typebox"),
      "@earendil-works/pi-tui": host.resolve("@earendil-works/pi-tui"),
      "@earendil-works/pi-ai": hostRoot + "/node_modules/@earendil-works/pi-ai/dist/compat.js",
      "@earendil-works/pi-ai/compat": hostRoot + "/node_modules/@earendil-works/pi-ai/dist/compat.js",
      "@earendil-works/pi-agent-core": hostRoot + "/node_modules/@earendil-works/pi-agent-core/dist/index.js",
      "@earendil-works/pi-coding-agent": hostRoot + "/dist/index.js",
    }

    registerHooks({
      resolve: (specifier, context, nextResolve) =>
        nextResolve(aliases[specifier] ?? specifier, context),
    })

    export const loadHostExtension = async (path: string): Promise<unknown> => {
      const { createJiti } = await import(
        hostRoot + "/dist/core/extensions/jiti-loader.js"
      )
      return createJiti(import.meta.url, {
        alias: aliases,
        moduleCache: false,
        fsCache: false,
      }).import(path, { default: true })
    }
  '';
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "pi-extensions";
  version = "1.0.0";
  src = ../ai;

  nativeBuildInputs = [
    pkgs.nodejs
    pkgs.git
    pkgs.nushell
    pkgs.direnv
    pkgs.which
    piHost
  ];

  dontConfigure = true;
  dontBuild = true;
  doCheck = true;

  checkPhase = ''
    runHook preCheck
    work="$TMPDIR/work"
    mkdir -p "$work/.tmp/task-renderer-tests"
    cp -r . "$work/ai"
    chmod -R u+w "$work/ai"
    git -C "$work" init -q
    rm -rf "$work/ai/pi/extensions/node_modules"
    ln -s ${checkNodeModules}/node_modules "$work/ai/pi/extensions/node_modules"
    cp ${hostSupport} "$work/ai/test/pi-host-test-support.ts"
    cp ${typecheckConfig} "$work/pi-host-tsconfig.json"
    (
      cd "$work"
      node ai/pi/extensions/node_modules/typescript/bin/tsc \
        --noEmit --project pi-host-tsconfig.json
      HOME="$TMPDIR/home"
      mkdir -p "$HOME/.nix-profile/bin"
      ln -s "$(command -v nu)" "$HOME/.nix-profile/bin/nu"
      ln -s "$(command -v direnv)" "$HOME/.nix-profile/bin/direnv"
      export HOME
      find ai/pi/extensions -name '*.test.ts' ! -path '*/node_modules/*' -print0 \
        | sort -z \
        | xargs -0 node --experimental-strip-types --import ./ai/test/pi-host-test-support.ts --test
    )
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -r pi/extensions "$out/extensions"
    cp -r pi/prompts "$out/prompts"
    chmod -R u+w "$out"
    rm -rf "$out/extensions/node_modules"
    ln -s ${runtimeNodeModules}/node_modules "$out/extensions/node_modules"
    runHook postInstall
  '';
}
