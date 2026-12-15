package:
package.overrideAttrs (previous: {
  patches = (previous.patches or [ ]) ++ [
    ./tool-transcript-clock.patch
    ./tool-start-persistence.patch
    ./tool-start-events.patch
    ./tool-start-projection.patch
    ./message-transcript-clock.patch
  ];
  postPatch = (previous.postPatch or "") + ''
    install -m 644 ${./transcript-clock.ts} packages/coding-agent/src/modes/interactive/transcript-clock.ts
  '';
})
