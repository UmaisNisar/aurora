# A Windows clone rewrites raw captures unless .gitattributes marks them -text

**When this matters:** cloning on Windows, adding new captures, or a bundle that differs from
another machine's.

- This machine has `core.autocrlf=true`. A real `git clone` of commit `b81dc53`, which had no
  `.gitattributes`, checked out 19 files in `data/raw` with CRLF. The SWPC text parsers then saw
  `\r`, with no error, because nothing checked the bytes.
- **The fix has two parts:**
  - `.gitattributes`: `* text=auto eol=lf`, plus `data/raw/** -text` and
    `packages/providers/src/fixtures/** -text`, so captures check out byte-exact.
  - `RawStore.load` verifies each file's sha256 against its manifest and throws if they differ.
- Scripts that write files on Windows (Python `open(..., newline="\n")`, Node) must write LF.

**How we found out:** Phase 2, 2026-11-30. The warnings in the Phase 1 commit led to a scratch
`git clone` and `git ls-files --eol data/raw`, which showed 19 `w/crlf`.
