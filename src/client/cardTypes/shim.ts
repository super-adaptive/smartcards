import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';

/**
 * The one React a card type face may use. The server compiles `import … from "react"` in a face into a read from this
 * global (see `bindReact` in `src/server/cardTypes/load.ts`), so faces share the app's hooks and context.
 */
(globalThis as Record<string, unknown>).__SAB_REACT__ = { react: React, 'react/jsx-runtime': jsxRuntime };
