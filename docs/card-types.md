# Card types

A card type is code that makes a kind of card special: its own typed fields with validation, values computed from them, its
own front and back face at Mid and Close zoom, reactions to status and lane or column changes, and keys on the card. Start
the server with `--card-types ./card-types` (or `SMARTCARDS_CARD_TYPES`); each folder in it is one type, compiled with
Bun at startup, so adding one needs no rebuild:

```
card-types/risk/
  type.json     id (= the folder name), name, icon, version, fields [{ id, name, kind: integer|number|text|choice, min?, max?, options? }]
  behavior.ts   default export: { validate?, derive?, react?, farColor?, gestures? }   (types: src/shared/cardTypes/api.ts)
  face.tsx      optional, default export: { Front?, Back? }
```

A folder that fails to compile or has an invalid `type.json` is logged (`card type <id> unavailable: <why>`) and skipped; the
rest load. Types are trusted code (no sandbox). An admin enables a loaded type per board in Settings, Types, "Add code type";
it then shows in the type picker, filters and for agents (`get_board` lists the fields of each code type under `codeTypes`;
`create_card` and `update_card` take `type_data`). The shipped `risk` type scores likelihood x impact (whole numbers 1 to 5,
both optional) with Low 1-4, Medium 5-12 and High 15-25 bands. Cards of a type that is not installed show "type unavailable",
keep their data (read-only) and stay movable. Type validators run on every new write (editor, REST, MCP); reactions run on
new writes only and are folded into the same change, so undo and replay never re-run them. Gesture keys cannot be `n`, `f`,
`z`, Space or `0` (Fit board), nor use modifiers. A type that uses one of them is reported unavailable at startup (`card type
<id> unavailable: gesture key 0 is reserved`): change its key to bring it back.
