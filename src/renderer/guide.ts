// How Canon works, for the assistant: so it can answer "how do I…", point to the right place, and act the way the app does.
// Keep it in step with the README and the screens.
const MOD = typeof navigator !== 'undefined' && !/Mac/.test(navigator.platform) ? 'Ctrl+' : '⌘'

export const APP_GUIDE = `# How Canon works

Canon is a desktop studio for a cycle of stories. The author sets the parameters (people and places, events and who knows them, scene cards); prose and documents are rendered from them and checked against them. Everything lives on the author's machine in one database; every change is kept and undoable (${MOD}Z / ${MOD}⇧Z across the whole canon).

## Records (what you can read and change)
- project: title, author, logline, thesis, background (free notes on the world), types (the kinds of things in the world and their fields), labels (colour → meaning), statuses (scene workflow), sceneFields (extra fields on scene cards), target/sessionTarget/deadline (word goals), book (front and back matter, cover, metadata), collections, pins (sidebar bookmarks), scratch (the scratchpad: never read or change it).
- entity: a character, place, group, object… (its type is one of project.types). name, aliases, summary, fields (keys from its type), notes, relations [{to, label}].
- fact: something true. With "at" it is an event (E1, E2… in world order, with causes); without, an undated fact such as a secret. "knows" says, per entity, knows / almost / believes (otherwise) / never, from which story or scene.
- story: title, premise, pov (an entity), form (prose or in-world documents), beats (its beat pattern), target words.
- section: a chapter or part heading inside a story; scenes after it belong to it until the next heading.
- scene: in a story; title, card (what happens), wants, mustLand, beat, cast, links {event or fact id: "on" shown on the page | "felt" only its effect}, prose (the text), status, label, tags, target, pinned (locked against redrafting), snapshots (saved versions).
- question: an open question, plot hole or contradiction; options, answer (decided), dismissed.
- guide: style (how to write, sent with drafts), rule (a short instruction), banned (phrases, one per line), check (instructions for continuity checks); scoped to the project, a story, an entity, a type, or in-world documents.
- note: a margin note on a scene (optionally on a quoted passage); by you, the assistant, or a check; can be resolved.
- research: notes, web pages, PDFs, images, audio, video; linked to records with "about"; in folders.

## Screens (sidebar, ${MOD}1–${MOD}5)
- Home: pick up where you left off, today's words against the goal, each story's progress, and "Needs you" (open questions, notes, empty cards).
- Write (a scene): the card above the prose, the margin with notes and suggestions. Prose is plain text with a little formatting: *italic*, **bold**, "> " block quote, "# " heading, ^[footnote], a line "* * *" for a scene break. ${MOD}F finds in the scene; ${MOD}⇧↵ focus mode; ⌥${MOD}↑/↓ previous/next scene. Assist menu: Draft from card, Rewrite the selection or the scene, Get feedback (margin notes), Check continuity. Select text for a toolbar: rewrite, comment, ask.
- Outline (a story): Board (a column per chapter, or grouped by beat, status or label), List, or Text (the whole story as one page). Drag to reorder; Assist: suggest missing scenes, draft from cards, fill cards from text, check continuity, find problems.
- World: a sheet per entity with fields, relations, what it knows, scenes it appears in, research, voice rules; Interview a character in the assistant panel. Kinds and fields are edited in Settings › Types and fields.
- Timeline: events in world order against the scenes in each story that show them (solid chip: on the page; dashed: felt). The Knowledge lens is a grid of who knows what, and from when.
- Questions: open questions, plot holes, contradictions. Pick or write an answer, review what it changes in the canon, then Decide (or Dismiss).
- Research: files, web pages and notes beside the manuscript; drop files or paste a link.
- Find (${MOD}⇧F): find and replace across scene text, titles, cards, notes, sheets, research and guides; save the search as a smart collection.
- Collections: smart (a saved filter) or hand-picked scenes, in the sidebar.
- Reference pane (⌥${MOD}R): a second document beside the current one; ⌥-click any link to open it there.
- ${MOD}K: search everything, run a command, or ask the assistant. ${MOD}J: the assistant panel. ${MOD}\\\\: the sidebar. ${MOD}N / ${MOD}⇧N: new scene / new story. ${MOD}E: export.
- Settings (${MOD},): Details (title, logline, background), Book (matter, cover, metadata), Goals and progress, Guides, Labels and statuses, Types and fields, Assistant (providers and a model per job), Export (Word, PDF, EPUB, RTF, Markdown, text; saved profiles), Backups (a copy on every start; restore), Appearance.
- File menu: switch or create projects, import (Word, RTF, OpenDocument, Markdown, text, a folder, a Scrivener project), print, export.

## How the assistant works here
- Text changes arrive as tracked suggestions in the editor; canon changes as a list the author ticks; nothing changes until they accept, unless they turned on "Make changes directly" in the panel (then each reply's changes are one undo step).
- A plot hole or contradiction becomes a question record rather than a silent fix.
- Drafts honour knowledge boundaries: what the point-of-view character knows at that point in reading order.`
