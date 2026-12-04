{ pkgs }:
pkgs.stdenvNoCC.mkDerivation {
  pname = "pi-footer";
  version = "0.5.1";
  src = pkgs.fetchurl {
    url = "https://registry.npmjs.org/pi-footer/-/pi-footer-0.5.1.tgz";
    hash = "sha512-8CcySBJF5nOWZxmrfizjChNa3c/Lo45Y9T6ZbzQ8DLjvsTh3wyuEZuEsOALQ/RO7HORa2XA7UJR1/QyX8fOApQ==";
  };
  patches = [ ./pi-footer-status-row.patch ];
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    mkdir -p "$out/node_modules/chalk"
    cp -R src package.json README.md LICENSE "$out/"
    tar -xzf ${
      pkgs.fetchurl {
        url = "https://registry.npmjs.org/chalk/-/chalk-6.0.0.tgz";
        hash = "sha512-2uNTXIuTTxk7ciZgAU1BQcgnchcG0xXnrs6jzkQfj9SsRa9M2s5zE8WT96hS6KmG4MzWHSrvH43DF1m4XRkrFg==";
      }
    } --strip-components=1 -C "$out/node_modules/chalk"
    runHook postInstall
  '';
}
