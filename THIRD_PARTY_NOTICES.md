Usage implementation and tests include substantial copies and mechanical translations from T3 Code.

Source: https://github.com/pingdotgg/t3code

Pinned revision: `75e4ceb96489a2fe92c710c79dbea59778cccfd1`.

The full MIT copyright and permission notice is retained in [third_party/t3code/LICENSE](third_party/t3code/LICENSE).

The module map, substitution records, literal-copy hashes, and test correspondence are in the Git history: `git show 9a4791216:orchestration/tickets/t_qtqjcup2/`.

```text
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Inter

The interface typeface is Inter, self-hosted as `assets/fonts/InterVariable.woff2` and
`assets/fonts/InterVariable-Italic.woff2`, unmodified from the official release.

Source: https://github.com/rsms/inter — release `v4.1`, `Inter-4.1.zip`
(sha256 `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`), files `web/InterVariable.woff2`
(sha256 `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3`) and
`web/InterVariable-Italic.woff2` (sha256 `e564f652916db6c139570fefb9524a77c4d48f30c92928de9db19b6b5c7a262a`).

Copyright (c) 2016 The Inter Project Authors. Licensed under the SIL Open Font License, Version 1.1.
The full licence text is retained in [third_party/inter/LICENSE.txt](third_party/inter/LICENSE.txt).

## JetBrains Mono

The code typeface in the conversation is JetBrains Mono, self-hosted as
`assets/fonts/JetBrainsMono-Regular.woff2` (sha256 `f1a7a03672cdd494ce0d5543fac6e4360fe22403c6de297fdc2e55a815f7baff`)
and `assets/fonts/JetBrainsMono-Bold.woff2` (sha256 `08863c7964612257a90bd821e3127dc5ccb0b5046f881673a1ade5809eb21d0f`),
unmodified webfont builds of the official release.

Source: https://github.com/JetBrains/JetBrainsMono

Copyright 2020 The JetBrains Mono Project Authors. Licensed under the SIL Open Font License, Version 1.1.
The full licence text is retained in [third_party/jetbrains-mono/LICENSE.txt](third_party/jetbrains-mono/LICENSE.txt).

## Archivo

Review's count of cards left is set in Archivo, self-hosted as `assets/fonts/Archivo-Folio.woff2`
(sha256 `22dfd179ed501c569b094a18d2e745d423c9991538228d20b643ac02f1def4f4`). It is a modified version:
the variable font `Archivo[wdth,wght].ttf` (sha256 `0e094a7d3c7c4c25cf1310c4b30014f1dae9332220b1c2c88f4fa996f0b05053`)
instanced at weight 900 and width 62 with fontTools `varLib.instancer`, then cut to the ten digits
with `pyftsubset` and saved as WOFF2.

Source: https://github.com/Omnibus-Type/Archivo

Copyright 2020 The Archivo Project Authors. Licensed under the SIL Open Font License, Version 1.1.
The full licence text is retained in [third_party/archivo/LICENSE.txt](third_party/archivo/LICENSE.txt).


## Abril Fatface

The large words of Your month, wrapped are set in Abril Fatface, self-hosted as `assets/fonts/AbrilFatface-Regular.ttf`
(sha256 `5971d4a3758a922a9fedc7f6fb825a96341a2e718c45a4b2c9a6b417c8c4dbe9`). It is unmodified, because "Abril" and
"Abril Fatface" are reserved font names.

Source: https://github.com/googlefonts/abrilfatface, commit `9d1486e10152a225e46f9d1f787410d7d269015e`

Copyright (c) 2011, TypeTogether. Licensed under the SIL Open Font License, Version 1.1.
The full licence text is retained in [third_party/abril-fatface/LICENSE.txt](third_party/abril-fatface/LICENSE.txt).

## Figtree

The small words of Your month, wrapped are set in Figtree, self-hosted as `assets/fonts/Figtree-Variable.ttf`
(sha256 `26ad3db9b31ff7dde67a91ff515d022d2f495cd506590699cf264f0bfe6fb714`), the unmodified variable font `Figtree[wght].ttf`.

Source: https://github.com/googlefonts/figtree, commit `032dfa7fe219ef3a02890d6d3add84eacc9aebfe`

Copyright 2022 The Figtree Project Authors. Licensed under the SIL Open Font License, Version 1.1.
The full licence text is retained in [third_party/figtree/LICENSE.txt](third_party/figtree/LICENSE.txt).

## d3-dsv

```text
Copyright 2013-2021 Mike Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## uqr

The QR code in Add iPhone and in `panels iphone-code` uses uqr 0.1.3.

```text
MIT License

Copyright (c) Project Nayuki
Copyright (c) 2023 Anthony Fu <https://github.com/antfu>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## GBrain

The memory of a home is GBrain 0.60.886.0 from https://github.com/garrytan/gbrain, unchanged. Regular Staff Messages Helper on a Mac also holds its library HelperCore, unchanged.

```text
MIT License

Copyright (c) 2026 Garry Tan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## PostgreSQL and pgvector

GBrain keeps its data in PostgreSQL 17.12, built by https://github.com/theseus-rs/postgresql-binaries, with pgvector 0.8.7 from https://github.com/pgvector/pgvector. Both have the PostgreSQL License. The packed file `memory_programs/programs.tar.zst` of a package holds the full texts in `postgres/COPYRIGHT`, `postgres/LICENSE` and `pgvector-LICENSE`.

The libraries beside PostgreSQL keep their own licenses, in `postgres/dependency-notices` of the same file.

We removed parts of the PostgreSQL build and changed no other file: GNU Readline, ncurses, Berkeley DB, Python, LLVM, SQLite and the libraries that only those used, and the programs that a home does not use, such as `psql`. `server/memory/repack_postgres.sh` holds the full list. `server/memory/release.json` holds the checksums of the original files and of ours.

## Gitleaks rules (v8.28.0)

Adapted from https://github.com/gitleaks/gitleaks/blob/v8.28.0/config/gitleaks.toml

MIT License

Copyright (c) 2019 Zachary Rice

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## WildChat-1M

`server/wrapped/logic/strangers.ts` holds counts from the first part of WildChat-1M by the Allen Institute for AI: how many people wrote each short phrase, and how often heavy users show each habit. It holds no message.

Source: https://huggingface.co/datasets/allenai/WildChat-1M. This product contains information from WildChat-1M, which is made available under the ODC Attribution License: https://opendatacommons.org/licenses/by/1-0/

## PDFium

The memory reads PDF files with PDFium, from the npm package `@hyzyla/pdfium` 3.0.1, unmodified. `server/package-lock.json` holds the checksum of the package. The program in it is `dist/pdfium.wasm`
(sha256 `beeaf5bbff216d555fecec7cd486072838c4632a2272d31b52ef1fd05008fe7c`), built by pdfium-lib 8046d from the PDFium branch `chromium/8046`, without V8 and XFA.

Source: https://github.com/hyzyla/pdfium

Copyright (c) 2023 Yevhenii Hyzyla. The package is licensed under the MIT License. The program includes these parts:

| Part | License |
| --- | --- |
| PDFium | BSD-3-Clause, Apache-2.0 |
| pdfium-lib | MIT |
| FreeType | FTL |
| HarfBuzz | MIT (Old MIT) |
| ICU | Unicode-3.0 and others |
| Abseil | Apache-2.0 |
| libjpeg-turbo | IJG, BSD-3-Clause, Zlib |
| zlib | Zlib |
| Little CMS | MIT |
| OpenJPEG | BSD-2-Clause |
| Anti-Grain Geometry 2.3 | AGG |
| fast_float | MIT |
| Emscripten | MIT or NCSA |
| musl libc | MIT |
| LLVM libc++, libc++abi and compiler-rt | Apache-2.0 WITH LLVM-exception |

Each release has the full texts next to the program: `server/node_modules/@hyzyla/pdfium/LICENSE.md` and `server/node_modules/@hyzyla/pdfium/THIRD_PARTY_NOTICES.md`.
