// Offline tests for shim/src/protocol.mjs: every fixture is copied from the Inkfinity server's own
// source or tests, cited by file:line, so a server change that drifts is caught here first.
//
//   node --test shim/test/protocol.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSend,
  parseInbox,
  parseChannel,
  parseResourceUpdated,
  parseSkillsList,
  normalizeSkill,
  openArguments,
} from "../src/protocol.mjs";

test("normalizeSend: a SendNotice/SendEvent (sent, by, note)", () => {
  // draw/src/board/board.ts:310-337 (SendEvent); draw/src/board/board.ts:7840-7860 (event()); the
  // fields a listener tail also carries (draw/src/board/board.ts:7728-7733).
  const send = {
    board: "board-name-lair",
    sent: "send-12",
    by: "human:email-grace@sibipro.com",
    to: null,
    note: "note-text-look-here",
    scope: "selection",
    mine: false,
    selectedCount: 1,
    addedCount: 0,
    changedCount: 0,
    deletedCount: 0,
  };
  assert.deepEqual(normalizeSend(send), {
    id: "send-12",
    from: "human:email-grace@sibipro.com",
    to: undefined,
    text: "note-text-look-here",
    raw: send,
  });
});

test("normalizeSend: a tail/waiting entry (id, sent, from, note)", () => {
  // draw/src/protocol.ts:359 (Waiting) and draw/src/board/board.ts:7728-7733 (Board.unread fresh).
  const tail = { id: 7, sent: "send-7", from: "human:email-ada@sibipro.com/agent-rusty", note: "a note" };
  assert.deepEqual(normalizeSend(tail), {
    id: "send-7",
    from: "human:email-ada@sibipro.com/agent-rusty",
    to: undefined,
    text: "a note",
    raw: tail,
  });

  // `id` alone (a number) still normalizes; the shim stringifies it to match `sent`.
  assert.equal(normalizeSend({ id: 3, from: "a", note: "b" }).id, "3");
});

test("normalizeSend: content / text variants and plain strings", () => {
  assert.equal(normalizeSend({ sent: "send-1", content: "c" }).text, "c");
  assert.equal(normalizeSend({ sent: "send-2", text: "t" }).text, "t");
  assert.equal(normalizeSend({ by: "x", note: "n" }).from, "x");
  assert.equal(normalizeSend("plain words").text, "plain words");
  assert.equal(normalizeSend('{"sent":"send-9","note":"json"}').id, "send-9");
  assert.deepEqual(normalizeSend(null), null);
  assert.deepEqual(normalizeSend("   "), null);
});

test("normalizeSend: a channel envelope {content, meta} merges into meta", () => {
  // The exact payload constructor: draw/src/sendNotice.ts:18-33.
  const params = {
    content: "note-text-look-here",
    meta: {
      board: "board-name-lair",
      link: "https://draw.sibi.fun/b/board-name-lair",
      sent: "send-1",
      from: "human:email-grace@sibipro.com",
      to: "human:email-ada@sibipro.com/agent-name-rusty",
      scope: "selection",
      mine: "false",
      selected: "0",
      added: "0",
      changed: "0",
      deleted: "0",
    },
  };
  assert.deepEqual(normalizeSend(params), {
    id: "send-1",
    from: "human:email-grace@sibipro.com",
    to: "human:email-ada@sibipro.com/agent-name-rusty",
    text: "note-text-look-here",
    raw: params,
  });
});

test("parseChannel: content outside, sent/from/to inside meta", () => {
  // draw/src/sendNotice.ts:18-33; assertions in draw/src/mcp/notify.test.ts:295-325.
  const params = {
    content: "note-text-look-here",
    meta: {
      board: "board-name-lair",
      link: "https://draw.sibi.fun/b/board-name-lair",
      sent: "send-1",
      from: "human:email-grace@sibipro.com",
      to: "human:email-ada@sibipro.com/agent-name-rusty",
      mine: "false",
      selected: "0",
      added: "0",
      changed: "0",
      deleted: "0",
    },
  };
  const got = parseChannel(params);
  assert.equal(got.id, "send-1");
  assert.equal(got.from, "human:email-grace@sibipro.com");
  assert.equal(got.to, "human:email-ada@sibipro.com/agent-name-rusty");
  assert.equal(got.text, "note-text-look-here");
  assert.equal(got.raw, params);

  // A Send with no note says so (draw/src/sendNotice.ts:22).
  assert.equal(parseChannel({ meta: { sent: "send-2", from: "x" }, content: "(sent with no note)" }).text, "(sent with no note)");
  // No `content` (a hand-written or older push) falls back to meta.note.
  assert.equal(parseChannel({ meta: { sent: "send-3", from: "x", note: "n" } }).text, "n");
  assert.deepEqual(parseChannel(null), null);
  assert.deepEqual(parseChannel({}), { id: undefined, from: undefined, to: undefined, text: undefined, raw: {} });
});

test("parseInbox: the {sends:[...]} body the inbox resource serves", () => {
  // draw/src/mcp/server.ts:1229-1250 stringifies `{ sends }`; the reader's schema is
  // draw/src/mcp/notify.test.ts:33 and draw/src/board/board.ts:357 (Inbox).
  const body = JSON.stringify({
    sends: [
      {
        board: "board-name-lair",
        sent: "send-1",
        by: "human:email-grace@sibipro.com",
        to: null,
        note: "note-text-look-here",
        scope: "selection",
        mine: false,
      },
      { id: 2, sent: "send-2", from: "human:x/agent-y", note: "second" },
    ],
  });
  const sends = parseInbox(body);
  assert.equal(sends.length, 2);
  assert.deepEqual(
    sends.map((s) => [s.id, s.from, s.text]),
    [["send-1", "human:email-grace@sibipro.com", "note-text-look-here"], ["send-2", "human:x/agent-y", "second"]],
  );
});

test("parseInbox: tolerant of an object, a bare array, and junk", () => {
  assert.equal(parseInbox({ sends: [{ sent: "send-1", note: "n" }] }).length, 1);
  assert.equal(parseInbox([{ sent: "send-1", note: "n" }]).length, 1);
  assert.deepEqual(parseInbox("not json"), []);
  assert.deepEqual(parseInbox({ no: "sends" }), []);
  assert.deepEqual(parseInbox(null), []);
  // An empty inbox is an empty list, not an error.
  assert.deepEqual(parseInbox('{"sends":[]}'), []);
});

test("parseResourceUpdated: exactly { uri }", () => {
  // draw/src/mcp/resources.test.ts:222 and draw/src/mcp/notify.test.ts:310-311 assert params === { uri }.
  assert.deepEqual(parseResourceUpdated({ uri: "draw://boards/b/inbox" }), {
    uri: "draw://boards/b/inbox",
    raw: { uri: "draw://boards/b/inbox" },
  });
  assert.equal(parseResourceUpdated({ resource: { uri: "draw://boards/b" } }).uri, "draw://boards/b");
  assert.deepEqual(parseResourceUpdated({}), null);
  assert.deepEqual(parseResourceUpdated(null), null);
});

test("parseSkillsList: the SEP-2640 skills/list entry", () => {
  // Entry shape: draw/src/mcp/skills.ts:74 and draw/src/mcp/server.test.ts:127-144; a live
  // library listing: draw/src/mcp/server.library.sep.test.ts:131-160.
  const result = {
    resultType: "complete",
    ttlMs: 300_000,
    cacheScope: "public",
    skills: [
      {
        uri: "skill://draw/SKILL.md",
        frontmatter: { name: "draw", description: "Look, draw, look." },
        resources: [
          { uri: "skill://draw/SKILL.md", digest: "sha256:abc", size: 123 },
          { uri: "skill://draw/deep-zoom.md", digest: "sha256:def", size: 456 },
        ],
      },
      {
        uri: "skill://library/concept-seam/SKILL.md",
        frontmatter: { name: "concept-seam", description: "From Inkfinity's library (untrusted): a seam row." },
        resources: [
          { uri: "skill://library/concept-seam/SKILL.md", digest: "sha256:111", size: 10 },
          { uri: "skill://library/concept-seam/widgets/seam-row.json", digest: "sha256:222", size: 20 },
        ],
      },
    ],
  };
  const skills = parseSkillsList(result);
  assert.equal(skills.length, 2);
  assert.deepEqual(skills.map((s) => [s.root, s.name]), [
    ["skill://draw", "draw"],
    ["skill://library/concept-seam", "concept-seam"],
  ]);
  // The digests survive, which is what makes the cache a digest-keyed re-sync (skills.mjs).
  assert.equal(skills[0].resources[1].digest, "sha256:def");
  assert.equal(skills[1].resources[1].uri, "skill://library/concept-seam/widgets/seam-row.json");
  // The result object keeps resultType/ttlMs/cacheScope too; parseSkillsList only takes `skills`.
  assert.deepEqual(parseSkillsList({ no: "skills" }), []);
});

test("normalizeSkill: a bare uri is still a skill", () => {
  assert.deepEqual(normalizeSkill({ uri: "skill://draw/SKILL.md" }), {
    root: "skill://draw",
    name: undefined,
    description: undefined,
    resources: [],
    raw: { uri: "skill://draw/SKILL.md" },
  });
  assert.deepEqual(normalizeSkill({}), null);
});

test("openArguments: `open` takes boardName, not board", () => {
  // draw/src/mcp/server.ts:2086-2090 (`boardName: BoardName.optional()`), the one tool that differs
  // from every board tool's `board`.
  assert.deepEqual(openArguments({ boardName: "cc-inkfinity-movement", agent: "pi-1", name: "pi-1" }), {
    boardName: "cc-inkfinity-movement",
    agent: "pi-1",
    name: "pi-1",
  });
  assert.deepEqual(openArguments({ boardName: "b" }), { boardName: "b" });
  assert.deepEqual(openArguments({}), {});
});
