import { describe, expect, it } from "vitest";
import { approvalSubjectForAction, shellCommandWords } from "../../workers/agents/src/script-engine/loop.js";

// D14-11 shellCommandWords bypass corpus (T0-1) and a seeded property test (T0-2 style).
// Spec: docs/specs/naelao-master-spec.md lines 5412-5440 (D14.M1.1.b, D14.M1.1.c) and line 5704 (D14-11).
// Invariant for every shape: a platform word that the shell would execute as a command is gated
// (subject = Bash.platform_commands), either found by the word scan or caught by the strict fallback.
// Evidence level: unit, no shell is executed.

const M = "mail send --to a@example.invalid x";
const SHAPES: string[] = [
  M,
  "env mail send",
  "env -i FOO=1 mail send",
  "env -u HOME mail send",
  'env -S "mail send"',
  "/usr/bin/env -S 'mail send'",
  "timeout 5 mail send",
  "timeout -s KILL 5 mail send",
  "nohup mail send",
  "nice -n 5 mail send",
  "xargs mail send",
  "xargs -I{} mail send {}",
  "xargs -I{} sh -c 'mail send {}'",
  "command -p mail send",
  "exec mail send",
  "sudo -u root mail send",
  "sudo mail send",
  "time mail send",
  "stdbuf -oL mail send",
  "watch -n 5 mail send",
  "coproc mail send",
  "echo x | mail send",
  "true && mail send",
  "true; mail send",
  "(mail send)",
  "{ mail send; }",
  "if true; then mail send; fi",
  "for x in 1; do mail send; done",
  "while true; do mail send; break; done",
  "until false; do mail send; break; done",
  "! mail send",
  "if mail send; then :; fi",
  '"mail" send',
  "'mail' send",
  'm""ail send',
  "m''ail send",
  "\\mail send",
  "\\m\\a\\i\\l send",
  '"/usr/bin/mail" send',
  "$'mail' send",
  "$'\\x6d\\x61il' send",
  "${IFS}mail send",
  "$IFS mail send",
  "cmd=mail; $cmd send",
  "${cmd:-mail} send",
  "find . -exec mail send {} \;",
  "find . -name x -execdir mail send \;",
  "awk 'BEGIN{system(\"mail send\")}'",
  "busybox mail send",
  "perl -e 'system(\"mail send\")'",
  "python3 -c 'import os; os.system(\"mail send\")'",
  "sed '1e mail send' file",
  "alias ls=mail; ls send",
  "echo `mail send`",
  "echo $(mail send)",
  "cat <<EOF\nmail send\nEOF",
  "eval 'ma''il send'",
  ". ./x.sh",
  'sh -c "mail send"',
  'FOO=1 "mail" send',
];

const subject = (commands: string) => approvalSubjectForAction("Bash", { commands }).name;

describe("D14-11 shell bypass corpus", () => {
  it("has 60 distinct bypass shapes", () => {
    expect(SHAPES.length).toBe(60);
    expect(new Set(SHAPES).size).toBe(60);
  });

  for (const [index, shape] of SHAPES.entries()) {
    it(`gates shape ${index + 1}: ${JSON.stringify(shape)}`, () => {
      // Gated subject: either the platform-commands subject or the named operation (for example mail.send).
      expect(subject(shape)).not.toBe("Bash");
    });
  }

  it("keeps ordinary read-only commands ungated", () => {
    for (const command of ["ls -la", "echo hello", "cat notes.txt | grep todo", "git status", "echo $HOME", "npm test -- --run"]) {
      expect(subject(command), command).toBe("Bash");
    }
  });

  it("returns undefined rather than a partial word list for an unanalysable shape", () => {
    expect(shellCommandWords("eval 'ma''il send'")).toBeUndefined();
  });
});

// Seeded property test: every generated shape puts the platform word in an executed position.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
const PREFIXES = ["", "true && ", "echo x | ", "if true; then ", "! ", "{ ", "env ", "xargs ", "sudo -u root ", "timeout 5 ", "command ", "nohup ", "x=1 ", "do ", "else "];
const WORDS = ["mail", '"mail"', "'mail'", 'm""ail', "m''ail", "\\mail", "ma\\il", '"ma"il', "$'mail'", "\\m\\a\\i\\l"];
const SUFFIXES = [" send", " send --to a@example.invalid", "; true", " < /dev/null"];

describe("D14-11 property: generated platform commands are gated", () => {
  it("gates 2000 seeded shapes built from transparent prefixes and quoted command names", () => {
    const next = rng(20261216);
    for (let i = 0; i < 2000; i++) {
      const prefix = PREFIXES[Math.floor(next() * PREFIXES.length)]!;
      const word = WORDS[Math.floor(next() * WORDS.length)]!;
      const suffix = SUFFIXES[Math.floor(next() * SUFFIXES.length)]!;
      const shape = `${prefix}${word}${suffix}`;
      expect(subject(shape), shape).not.toBe("Bash");
    }
  });
});
