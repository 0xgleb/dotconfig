# Nix

## Patterns to check

| Signal                                   | Example                                                                       | Approach                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------- |
| Import-from-derivation (IFD)             | `import "${pkgs.runCommand "x" {} "..."}/out.nix"`                            | generate at build time or commit the file      |
| `with pkgs;` over a large/ambiguous body | `with pkgs; [ git curl ... ]` spanning a long block                           | `inherit (pkgs) git curl;` or scope it tightly |
| `with lib;` at module top                | pollutes scope, shadows args                                                  | `inherit (lib) mkIf mkOption types;`           |
| Manual `optional`-style conditional      | `if cond then [ pkg ] else []`                                                | `lib.optionals cond [ pkg ]`                   |
| Manual single-element conditional        | `(if cond then [ x ] else [])`                                                | `lib.optional cond x`                          |
| Manual conditional string                | `if cond then "--flag" else ""`                                               | `lib.optionalString cond "--flag"`             |
| Hand-built PATH                          | `"${a}/bin:${b}/bin"`                                                         | `lib.makeBinPath [ a b ]`                      |
| Hand-rolled attrset map                  | `builtins.listToAttrs (map ...)` to transform values                          | `lib.mapAttrs` / `lib.genAttrs`                |
| `rec { a = 1; b = a + 1; }`              | self-referential attrset                                                      | `let a = 1; in { inherit a; b = a + 1; }`      |
| `<nixpkgs>` / channel lookup in a flake  | `import <nixpkgs> {}`                                                         | use `inputs.nixpkgs`                           |
| Unpinned fetch                           | `builtins.fetchTarball url` with no `sha256`                                  | pin a hash or use `fetchFromGitHub`            |
| Impure builtin in eval                   | `builtins.currentTime`, `builtins.getEnv`, `builtins.currentSystem` for logic | pass values in explicitly                      |
| Missing `meta`                           | derivation with no `meta` block                                               | add description/license/platforms/mainProgram  |
| String-interpolated path                 | `"${toString ./.}/file"`                                                      | path literal `./file`                          |
| Hardcoded `/bin/` path                   | `"${pkg}/bin/prog"`                                                           | `lib.getExe pkg` (set `meta.mainProgram`)      |
| Overriding all `phases`                  | `phases = [ "installPhase" ];`                                                | use phase hooks; keep defaults / `dontUnpack`  |
| `name = "foo-1.0"`                       | bundled name+version                                                          | `pname` + `version`                            |
| Build tool in `buildInputs`              | `buildInputs = [ pkg-config cmake ];`                                         | `nativeBuildInputs`                            |
| Manual `pkgs` threading                  | `import ./pkg.nix { inherit pkgs; }`                                          | `pkgs.callPackage ./pkg.nix {}`                |
| Repetition instead of `inherit`          | `{ foo = foo; bar = bar; }`                                                   | `{ inherit foo bar; }`                         |
| Gratuitous `mkForce`                     | forcing a value `mkMerge`/`mkDefault` would resolve                           | restructure or `mkDefault`                     |
| Heavy closure for a script               | full `python3` pulled in for a wrapper                                        | minimize deps / `writeShellApplication`        |

## Useful patterns

- `lib.mkIf` / `lib.mkMerge` for conditional config
- `pkgs.callPackage ./pkg.nix {}` for dependency injection
- `pname` + `version` and a complete `meta` block
- `meta.mainProgram` + `lib.getExe` instead of `${pkg}/bin/x`
- Flake inputs pinned with `inputs.X.follows` to dedupe
- `inherit (lib) ...` / `inherit (pkgs) ...` scoping
- `lib.optionals` / `lib.optional` / `lib.optionalString`
- `.override` / `.overrideAttrs` for tweaks instead of forking
- Path literals copied to the store
- `fetchFromGitHub` with a pinned hash
- `nativeBuildInputs` vs `buildInputs` used correctly
- `writeShellApplication` with `runtimeInputs` (PATH + shellcheck)
- `mkOption` with a precise `lib.types` for module options
