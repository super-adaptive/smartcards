// The tool catalogue of the MCP server: instructions, tool schemas, and which tools only read.

import { DEFAULT_CANVAS_ID } from '../../shared/canvas';
import { COLUMN_TINTS, ICON_PACKS, MIN_COLUMN_W } from '../../shared/columns';
import { boardReadTools } from './boardReadSchema';
import { BRAINSTORM_INSTRUCTIONS, brainstormTools } from './brainstormSchema';
import { CLONE_INSTRUCTIONS, cloneTools } from './cloneSchema';
import { COMMAND_INSTRUCTIONS, commandTools } from './commandSchema';
import { LANE_INSTRUCTIONS, laneTools } from './laneSchema';
import { LAYOUT_INSTRUCTIONS, layoutTools } from './layoutSchema';
import { LINK_INSTRUCTIONS, linkTools } from './linkSchema';
import { STORY_MAP_INSTRUCTIONS, storyMapTools } from './storyMapSchema';
import { TEMPLATE_INSTRUCTIONS, TEMPLATE_READ_TOOLS, templateTools } from './templateTools';
import { TRACKER_INSTRUCTIONS, trackerTools } from './trackerTools';
import { IMPORT_INSTRUCTIONS, importTools, KEY_INSTRUCTIONS, upsertTools } from './upsertSchema';
import { viewScope } from './viewTools';
import { WIDGET_INSTRUCTIONS, widgetTools } from './widgetSchema';

export const instructions = (initiativeRule: string) =>
  `Smartcards is a live planning board shared with people in a meeting room. Cards you create or change appear
on the board immediately. Boards have lanes (rows, by business value), columns (stored as zones: a team, domain, phase
or any grouping; set_column creates and edits them), card types, statuses, people and relations. Refer
to a board, lane, card, person or relation by id; status, type, lane, column and owner also accept an exact
(case-insensitive) name. Default status ids: not-started, in-progress, blocked, needs-decision, done (call get_board
for the board's own list). ${initiativeRule} The board records which one you chose, so be honest about it. Write tools
return the changed item and a url that opens it on the board. Tool failures come back with isError set and the change
is not made.

Boards sit on a canvas. An area is a named, tinted region of the canvas that groups boards (a team, a theme, a quarter);
a board is in at most one area, and moving an area moves its boards with it. get_canvas shows the areas and where every
board is; set_area, move_area, remove_area and place_board arrange them. Areas never overlap each other, and an area
grows to hold a board placed into it. Change an area's text and look, or its position and size, in separate set_area calls.

A view is a saved place on a canvas (a viewport, a board, an area or a lane) with optional filters, for someone to jump
to. Personal views (scope "personal") are your token's owner's own and need login; shared views are seen by everyone who
reads the canvas, and their scope says who manages them: a board's (a board admin of it), or an area's or the canvas's
(a canvas admin). list_views marks a view whose board, area or lane is gone as unavailable, with the reason. A jump is the person's own: saving a view never moves anyone's camera.

${LINK_INSTRUCTIONS}

${CLONE_INSTRUCTIONS}

${STORY_MAP_INSTRUCTIONS}

${BRAINSTORM_INSTRUCTIONS}

${WIDGET_INSTRUCTIONS}

${TRACKER_INSTRUCTIONS}${LANE_INSTRUCTIONS}${LAYOUT_INSTRUCTIONS}${KEY_INSTRUCTIONS}${IMPORT_INSTRUCTIONS}${COMMAND_INSTRUCTIONS}

${TEMPLATE_INSTRUCTIONS}`;
export const INSTRUCTIONS =
  instructions(`Every write tool needs agent_id and initiative: use initiative "request" when a
person asked for this change, or "self" when you act on your own initiative. The server records the owner of your token
as the person who asked. An agent_id may not read as a person: not starting with "u-", and not a person's
id or name. A failed write can still have added your token's owner to the board's people, as opening the board would.

You act with your token's owner's roles, read on every call. Everyone signed in reads every canvas and board. A
member changes the cards, lanes, columns and relations of every board whose editing is open ("everyone"); a board
restricted to named editors ("named") is changed only by its named editors and board admins. A viewer changes nothing.
A board admin (the board's creator, and whoever a board admin adds) also manages the board: its settings, its access
(set_board_access) and place_board. A canvas admin (the canvas's creator, and whoever a canvas admin adds with
set_canvas_admin) edits areas (set_area, move_area, remove_area), places any board and manages canvas-wide views; being
canvas admin does not make anyone a board admin. Who may create boards and canvases is the organisation's policy.
list_people without a board lists every account, to name one by id or e-mail. A refused write says which role it
needs, to ask a person for.`);

export const str = { type: 'string' };
export const board = { type: 'string', description: 'Board id (see list_boards)' };
export const actorProps = {
  agent_id: { type: 'string', description: 'Your stable agent id, e.g. "claude-1"' },
  initiative: {
    type: 'string',
    enum: ['request', 'self'],
    description: '"request" if a person asked for this change, "self" if you act on your own initiative',
  },
};
const cardRef = (what: string) => ({
  type: 'string',
  description: `Card id, or the id of a linked clone on this board: ${what}`,
});
const editedCard = cardRef('the change goes to the card it shows, on its own board');
const movedCard = cardRef('the clone moves on this board');
export const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});
export const read = (properties: Record<string, unknown>, required: string[]) => schema(properties, required);
export const write = (properties: Record<string, unknown>, required: string[]) =>
  schema({ ...actorProps, ...properties }, ['agent_id', 'initiative', ...required]);

export const canvasProp = {
  type: 'string',
  description: `Canvas id (see list_canvases); default "${DEFAULT_CANVAS_ID}"`,
};
export const areaLook = {
  title: { type: 'string', description: 'At most 120 characters' },
  description: { type: ['string', 'null'] },
  icon: {
    type: ['string', 'null'],
    description:
      'A Lucide component name (Users, ShoppingCart) or a pack icon id (tabler:building-store, ph:storefront, mdi:store, simple-icons:github); find them with search_icons',
  },
  image: { type: ['string', 'null'], description: 'data:image/(png|jpeg|webp);base64,… at most 48 KB' },
  color: { type: ['string', 'null'], enum: [...COLUMN_TINTS, null] },
};

export const TOOLS = [
  ['list_canvases', 'List all canvases with their board counts.', read({}, [])],
  [
    'search_icons',
    'Find icons for a column, an area or a story-map column by name. Lucide names match first (Users, ShoppingCart); then pack ids: tabler, ph (Phosphor), mdi (Material Design) and simple-icons (brand logos).',
    read(
      {
        query: { type: 'string', description: 'Words of the name, e.g. "store" or "building store"' },
        pack: { type: 'string', enum: ['lucide', ...ICON_PACKS.map((p) => p.prefix)], description: 'Only this pack' },
        limit: { type: 'number', description: 'At most this many (1 to 200, default 40)' },
      },
      ['query'],
    ),
  ],
  [
    'list_boards',
    'List all boards with card and lane counts. With canvas, only the boards on that canvas. Archived boards (a closed brainstorm session) are left out unless archived is true.',
    read(
      {
        canvas: { type: 'string', description: 'Canvas id (see list_canvases)' },
        archived: { type: 'boolean', description: 'Also list archived boards (each says archived: true)' },
      },
      [],
    ),
  ],
  [
    'get_canvas',
    "Read a canvas: its canvas admins, its areas (title, look, rectangle and the ids of their boards) and where every board is, with the area it is in, the board's admins and its editing rule.",
    read({ canvas: canvasProp }, []),
  ],
  ...boardReadTools({ read, board }),
  [
    'get_changes',
    'Read the change log of a board: entries after a sequence number and/or since an ISO timestamp.',
    read({ board, after_seq: { type: 'integer' }, since: { type: 'string', description: 'ISO timestamp' } }, ['board']),
  ],
  [
    'get_card_history',
    'Read everything the logs say happened to one card, newest first: its own board log, its clones, a story-map life before a release and the cross-board links that name it. A deleted card still has a history.',
    read({ board, card: { type: 'string', description: 'card id (or the id of a clone of it)' } }, ['board', 'card']),
  ],
  [
    'list_people',
    'With board: the people (and registered agents) of that board. Without: every account (id, name, e-mail, kind, disabled).',
    read({ board }, []),
  ],
  [
    'set_board_access',
    'Change one thing about who may manage or edit a board, by a board admin of it: change is { add_admin: user }, { remove_admin: user }, { add_editor: user }, { remove_editor: user } (user = account id or e-mail) or { editing: "everyone" | "named" }. A board keeps at least one board admin; a viewer can\'t be listed.',
    write({ board, change: { type: 'object' } }, ['board', 'change']),
  ],
  [
    'set_canvas_admin',
    'Make a user (account id or e-mail) a canvas admin (admin true) or no longer one (admin false), by a canvas admin. A canvas keeps at least one canvas admin.',
    write({ canvas: canvasProp, user: str, admin: { type: 'boolean' } }, ['user', 'admin']),
  ],
  [
    'create_card',
    'Create a card. It is placed automatically in its lane and column: near related_to cards when given, else after ' +
      'the cards of its group (a new group starts on an empty row).',
    write(
      {
        board,
        lane: str,
        title: str,
        column: { type: 'string', description: 'Column id or name (default: the first column)' },
        zone: { type: 'string', description: 'Older name for column' },
        type: str,
        status: str,
        priority: { type: ['integer', 'null'], enum: [1, 2, 3, 4, null] },
        owner: { type: 'string', description: 'Person or agent id or name' },
        description: str,
        fields: { type: 'object', description: 'Custom field values keyed by field id or name' },
        type_data: {
          type: 'object',
          description:
            'Values for the fields of the card type (see codeTypes in get_board), keyed by field id or name; null clears one',
        },
        link: str,
        value_cards: {
          type: 'array',
          items: str,
          description: 'Value cards of the lane (ids or titles) the card counts towards',
        },
        related_to: { type: 'array', items: str, description: 'Card ids to place the new card next to' },
        group: { type: 'string', description: 'A theme (at most 60 characters); its cards are placed together' },
        key: { type: 'string', description: 'Your stable name for the card, unique on the board, e.g. MEM-482' },
      },
      ['board', 'lane', 'title'],
    ),
  ],
  [
    'update_card',
    'Change fields of a card. changes may hold title, type, priority, owner (null clears), description, fields, link, ' +
      'type_data (values for the fields of the card type, see codeTypes in get_board; the server validates them), value_cards (array of value card ids or titles of the card\'s own lane; replaces the links, [] clears), group (a theme of at most 60 characters; "" clears), key (your stable name for it; "" clears).',
    write({ board, card: editedCard, changes: { type: 'object' } }, ['board', 'card', 'changes']),
  ],
  [
    'set_status',
    'Set the status of a card (id or name).',
    write({ board, card: editedCard, status: str }, ['board', 'card', 'status']),
  ],
  [
    'move_card',
    'Move a card to another lane and/or column; it is placed in a free slot, after its group (or the group given, ' +
      'which it then joins).',
    write({ board, card: movedCard, lane: str, column: str, zone: str, group: str }, ['board', 'card', 'lane']),
  ],
  [
    'set_column',
    'Create a column (omit column; name required; appended at the right, 400 wide) or edit one (column = id or name; ' +
      'only the fields given change, null clears description, icon, image or color). Widening or narrowing a column ' +
      'moves the columns to its right, cards included. A column has an icon or an image, not both.',
    write(
      {
        board,
        column: { type: 'string', description: 'Column id or name to edit; omit to create' },
        name: str,
        description: { type: ['string', 'null'] },
        icon: {
          type: ['string', 'null'],
          description:
            'A Lucide component name (Users, ShoppingCart) or a pack icon id (tabler:building-store, ph:storefront, mdi:store, simple-icons:github); find them with search_icons',
        },
        image: { type: ['string', 'null'], description: 'data:image/(png|jpeg|webp);base64,… at most 48 KB' },
        color: { type: ['string', 'null'], enum: [...COLUMN_TINTS, null] },
        width: { type: 'number', description: `At least ${MIN_COLUMN_W}` },
      },
      ['board'],
    ),
  ],
  [
    'add_relation',
    'Add a relation of a relation type (e.g. blocks, needs) from one card to another.',
    write({ board, type: str, from: str, to: str }, ['board', 'type', 'from', 'to']),
  ],
  [
    'set_presence',
    'Show on the board which card you are working on, for 60 s (call again to renew), with an optional short description (at most 80 characters, plain text). Pass card=null to clear it. Writes show you on the cards you touch for 30 s without this. Never stored.',
    write(
      {
        board,
        card: { type: ['string', 'null'], description: 'Card id, or null to clear' },
        doing: { type: 'string', description: 'What you are doing, at most 80 characters' },
      },
      ['board', 'card'],
    ),
  ],
  [
    'reverse_relation',
    'Reverse a relation in one step: B blocks A becomes A blocks B (same id and type). Refused if the reverse already exists.',
    write({ board, relation: str }, ['board', 'relation']),
  ],
  [
    'retype_relation',
    'Change the type of a relation in one step (same id and ends; type is a relation type id of the board). Refused if a relation of that type already joins the same cards.',
    write({ board, relation: str, type: str }, ['board', 'relation', 'type']),
  ],
  ['remove_relation', 'Remove a relation by id.', write({ board, relation: str }, ['board', 'relation'])],
  ['add_note', 'Add a note to a card.', write({ board, card: editedCard, text: str }, ['board', 'card', 'text'])],
  [
    'add_value_card',
    'Add a value card (goal) to a lane, optionally with a numeric target.',
    write(
      {
        board,
        lane: str,
        title: str,
        target: {
          type: 'object',
          properties: { current: { type: 'number' }, target: { type: 'number' }, unit: str },
          required: ['current', 'target', 'unit'],
        },
      },
      ['board', 'lane', 'title'],
    ),
  ],
  [
    'set_area',
    'Create an area (omit area; title required; at x and y if given, else around boards if given, else in a free spot) ' +
      'or edit one (area = id or exact title; only the fields given change, null clears description, icon, image or ' +
      'color). x, y, width and height resize it, and it must keep holding its boards; send them and text fields in separate calls. An area has an icon or an image, not both.',
    write(
      {
        canvas: canvasProp,
        area: { type: 'string', description: 'Area id or exact title to edit; omit to create' },
        ...areaLook,
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        boards: { type: 'array', items: str, description: 'Board ids to put in a new area; it is fitted around them' },
      },
      [],
    ),
  ],
  [
    'move_area',
    'Move an area (id or exact title) to x, y; the boards in it move by the same amount.',
    write({ canvas: canvasProp, area: str, x: { type: 'number' }, y: { type: 'number' } }, ['area', 'x', 'y']),
  ],
  [
    'remove_area',
    'Remove an area (id or exact title); its boards stay where they are, outside any area.',
    write({ canvas: canvasProp, area: str }, ['area']),
  ],
  [
    'place_board',
    'Put a board on its canvas, into an area or out of it. area = id or exact title, or null for none; left out, the ' +
      "board keeps its area. With an area and no x and y, the board goes right of the area's rightmost member, aligned with its top, and the area grows to hold it. Given x and y must lie inside the area. To take a board out of an area (area null) also give x and y outside it.",
    write(
      {
        board,
        canvas: canvasProp,
        area: { type: ['string', 'null'] },
        x: { type: 'number' },
        y: { type: 'number' },
      },
      ['board'],
    ),
  ],
  [
    'list_views',
    'List a canvas\'s shared views and your token owner\'s personal ones: id, name, scope ("personal" for theirs), ' +
      'target, filter, level (when it pins one), available and, when not, the reason (board, area or lane).',
    read({ canvas: canvasProp }, []),
  ],
  [
    'save_view',
    'Save a view, or with view change that one (only name, target, filter and level given change; null clears the ' +
      'filter or the level). A view keeps its scope: to move one, save it in the new scope and remove the old one.',
    write(
      {
        canvas: canvasProp,
        view: { type: 'string', description: 'Id of the view to change; omit to save a new one' },
        name: { type: 'string', description: 'At most 80 characters' },
        scope: viewScope,
        target: {
          type: 'object',
          description:
            '{ kind: "viewport", x, y, zoom } (x, y: the canvas point at the screen centre), { kind: "board", id, ' +
            'zoom?: "far" | "mid" | "close" }, { kind: "area", id } or { kind: "lane", boardId, laneId }',
        },
        filter: {
          type: ['object', 'null'],
          description: '{ board?: { boardId, state: a board filter } }, or null',
        },
        level: {
          type: ['string', 'integer', 'null'],
          description:
            '"boards", "tiles" for board tiles, a number for the area level (saved as depth 1), or null to remove it',
        },
      },
      ['scope'],
    ),
  ],
  [
    'remove_view',
    'Remove a view, named with the scope it is in.',
    write({ canvas: canvasProp, view: str, scope: viewScope }, ['view', 'scope']),
  ],
  ...linkTools({ read, write, canvasProp }),
  ...cloneTools({ write, board }),
  ...storyMapTools({ write, board }),
  ...brainstormTools({ write, board, canvasProp }),
  ...widgetTools({ read, write, board }),
  ...trackerTools({ read, board }),
  ...laneTools({ write, board }),
  ...layoutTools({ write, board }),
  ...upsertTools({ write, board }),
  ...importTools({ write, board, canvasProp }),
  ...commandTools({ write, board, canvasProp }),
  ...templateTools({ read, write, canvasProp }),
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

export const READ_TOOLS = new Set([
  'list_canvases',
  'search_icons',
  'list_boards',
  'get_canvas',
  'get_board',
  'get_changes',
  'get_card_history',
  'list_people',
  'list_views',
  'list_links',
  'get_burnup',
  'get_burndown',
  'get_tracker_connection',
  'render_board',
  ...TEMPLATE_READ_TOOLS,
]);
