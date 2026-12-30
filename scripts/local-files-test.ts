// Checks for editing Markdown and text files in place: what wasn't edited must come back byte for byte.
import { joinText, splitText, trimLocalFiles, type LocalFileEntry } from "../src/lib/localFiles";
import { samePath } from "../src/lib/platform";
import { mergeMarkdown, sameMarkdown } from "../src/lib/markdownMerge";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) {
    failures += 1;
    process.exitCode = 1;
  }
  console.log(`${ok ? "OK    " : "FAILED"} ${label}${ok ? "" : `\n  got      ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`}`);
}

const original = `Title
=====

A paragraph that is
wrapped by hand, with *emphasis*.

* one
* two

  with a second paragraph

| a | b |
|---|:-:|
| 1 | 2 |

\`\`\`js
let a = 1;

let b = 2;
\`\`\`

See [the site][s].

[s]: https://formstr.app

Last line
`;

// As the visual editor writes it.
const editor = `# Title

A paragraph that is wrapped by hand, with *emphasis*.

- one
- two

  with a second paragraph

| a | b |
| --- | :-: |
| 1 | 2 |

\`\`\`js
let a = 1;

let b = 2;
\`\`\`

See [the site](https://formstr.app).

Last line`;

check("nothing edited keeps the file", mergeMarkdown(original, editor), original);
check(
  "one edited paragraph changes only it",
  mergeMarkdown(original, editor.replace("wrapped by hand", "edited")),
  original.replace("A paragraph that is\nwrapped by hand", "A paragraph that is edited"),
);
check(
  "a new paragraph is added in place",
  mergeMarkdown(original, editor.replace("- one", "New one.\n\n- one")),
  original.replace("* one", "New one.\n\n* one"),
);
check(
  "a removed block leaves the rest",
  mergeMarkdown(original, editor.replace(/- one\n- two\n\n {2}with a second paragraph\n\n/, "")),
  original.replace(/\* one\n\* two\n\n {2}with a second paragraph\n\n/, ""),
);
check(
  "a link definition used elsewhere survives removing the text before it",
  mergeMarkdown(original, editor.replace("See [the site](https://formstr.app).\n\n", "")).includes("[s]: https://formstr.app"),
  true,
);
check("an added last paragraph", mergeMarkdown("One\n", "One\n\nTwo"), "One\n\nTwo\n");
check("an empty file", mergeMarkdown("", "Hello"), "Hello");
check("tight blocks stay tight", mergeMarkdown("# A\ntext\n# B\n", "# A\n\ntext\n\n# B"), "# A\ntext\n# B\n");
check("pictures are noticed", sameMarkdown("![a](b.png)", ""), false);
check("loose lists and wrapping look the same", sameMarkdown("- a\n\n- b\n\nx\ny", "- a\n- b\n\nx y"), true);

for (const text of ["﻿---\ntitle: x\n---\n\n# Hi\r\nthere\r\n".replace(/\r?\n/g, "\r\n"), "a\nb", "a\r\nb\r\n", ""]) {
  const { body, shell } = splitText(text, "md");
  check(`line ends, BOM and front matter survive (${JSON.stringify(text.slice(0, 12))})`, joinText(body, shell), text);
}
check("on Linux, capitals make another file", samePath("/a/notes.md", "/a/Notes.md", true), false);
check("on Windows and macOS they don't", samePath("C:\\notes.md", "C:\\Notes.md", false), true);

const listed = (id: string, more: Partial<LocalFileEntry> = {}): LocalFileEntry => ({ id, path: id, name: id, format: "md", openedAt: 0, ...more });
const ids = (entries: LocalFileEntry[]) => entries.map((entry) => entry.id).join("");
check("the oldest file drops off a full list", ids(trimLocalFiles([listed("a"), listed("b"), listed("c")], 2)), "ab");
check("one with unsaved edits doesn't", ids(trimLocalFiles([listed("a"), listed("b"), listed("c", { unsaved: true })], 2)), "ac");
check(
  "nor one still to be uploaded, nor the one just opened",
  ids(trimLocalFiles([listed("a"), listed("b", { cloud: { address: "x", version: 1, owed: true } }), listed("c", { unsaved: true })], 1)),
  "abc",
);
console.log(failures === 0 ? "All local file checks passed." : `${failures} FAILED.`);
