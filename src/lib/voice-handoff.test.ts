import assert from "node:assert/strict";
import test from "node:test";
import {
  combineVoiceTranscriptWithDraft,
  consumeVoiceHandoff,
  consumeVoiceHandoffPayload,
  parseAssistantRecordParam,
  stageVoiceHandoff,
  type VoiceHandoffHost,
} from "./voice-handoff";

test("a completed hub recording crosses the route once and only for its token", () => {
  const host: VoiceHandoffHost = {};
  const file = { name: "Voice memo.m4a" } as File;
  const token = stageVoiceHandoff(file, host);

  assert.equal(consumeVoiceHandoff("wrong-token", host), null);
  assert.equal(consumeVoiceHandoff(token, host), file);
  assert.equal(consumeVoiceHandoff(token, host), null);
});

test("consumeVoiceHandoffPayload preserves chat and dictate modes plus fallbackTranscript once", () => {
  const host: VoiceHandoffHost = {};
  const chatFile = { name: "Voice question.webm" } as File;
  const chatToken = stageVoiceHandoff(chatFile, host, "chat", "Who is arriving Friday?");

  assert.equal(consumeVoiceHandoffPayload("bad-token", host), null);
  assert.deepEqual(consumeVoiceHandoffPayload(chatToken, host), {
    file: chatFile,
    mode: "chat",
    fallbackTranscript: "Who is arriving Friday?",
  });
  assert.equal(consumeVoiceHandoffPayload(chatToken, host), null);

  const dictateFile = { name: "Voice memo.m4a" } as File;
  const dictateToken = stageVoiceHandoff(dictateFile, host, "dictate");
  assert.deepEqual(consumeVoiceHandoffPayload(dictateToken, host), {
    file: dictateFile,
    mode: "dictate",
  });
  assert.equal(consumeVoiceHandoffPayload(dictateToken, host), null);
});

test("parseAssistantRecordParam maps query params to voice modes", () => {
  assert.equal(parseAssistantRecordParam("chat"), "chat");
  assert.equal(parseAssistantRecordParam("dictate"), "dictate");
  assert.equal(parseAssistantRecordParam("1"), "dictate");
  assert.equal(parseAssistantRecordParam("0"), null);
  assert.equal(parseAssistantRecordParam("other"), null);
  assert.equal(parseAssistantRecordParam(null), null);
});

test("combineVoiceTranscriptWithDraft joins non-empty parts cleanly", () => {
  assert.equal(combineVoiceTranscriptWithDraft("", "  When is check-in?  "), "When is check-in?");
  assert.equal(combineVoiceTranscriptWithDraft("  Hi Bucky  ", ""), "Hi Bucky");
  assert.equal(
    combineVoiceTranscriptWithDraft("  For July:  ", "  Who is booked in the Loft?  "),
    "For July:\nWho is booked in the Loft?"
  );
  assert.equal(combineVoiceTranscriptWithDraft("   ", "   "), "");
});
