import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveVoiceChatAudioMime,
  validateVoiceChatAudio,
  VOICE_CHAT_MAX_BYTES,
} from "./voice-transcribe";

test("resolveVoiceChatAudioMime keeps explicit audio mime types", () => {
  assert.equal(resolveVoiceChatAudioMime("clip.webm", "audio/webm;codecs=opus"), "audio/webm;codecs=opus");
  assert.equal(resolveVoiceChatAudioMime("clip.m4a", "AUDIO/mp4"), "AUDIO/mp4");
});

test("resolveVoiceChatAudioMime falls back to extension for empty or octet-stream", () => {
  assert.equal(resolveVoiceChatAudioMime("Voice.M4A", ""), "audio/mp4");
  assert.equal(resolveVoiceChatAudioMime("note.mp4", "application/octet-stream"), "audio/mp4");
  assert.equal(resolveVoiceChatAudioMime("note.webm", ""), "audio/webm");
  assert.equal(resolveVoiceChatAudioMime("note.ogg", "application/octet-stream"), "audio/ogg");
  assert.equal(resolveVoiceChatAudioMime("note.mp3", ""), "audio/mpeg");
  assert.equal(resolveVoiceChatAudioMime("note.wav", ""), "audio/wav");
});

test("resolveVoiceChatAudioMime rejects non-audio files", () => {
  assert.equal(resolveVoiceChatAudioMime("photo.png", "image/png"), null);
  assert.equal(resolveVoiceChatAudioMime("notes.txt", "application/octet-stream"), null);
  assert.equal(resolveVoiceChatAudioMime("clip", ""), null);
});

test("validateVoiceChatAudio validates size and audio type", () => {
  assert.deepEqual(
    validateVoiceChatAudio({ name: "empty.webm", type: "audio/webm", size: 0 }),
    { ok: false, status: 400, error: "Recording was empty. Try speaking again." }
  );

  assert.deepEqual(
    validateVoiceChatAudio({ name: "long.m4a", type: "audio/mp4", size: VOICE_CHAT_MAX_BYTES + 1 }),
    {
      ok: false,
      status: 413,
      error: "Voice message is too long for chat. Use Dictate record for longer recordings.",
    }
  );

  assert.deepEqual(
    validateVoiceChatAudio({ name: "doc.pdf", type: "application/pdf", size: 1024 }),
    { ok: false, status: 400, error: "Only audio recordings can be transcribed here." }
  );

  assert.deepEqual(
    validateVoiceChatAudio({ name: "question.webm", type: "audio/webm;codecs=opus", size: 2048 }),
    { ok: true, contentType: "audio/webm;codecs=opus" }
  );

  assert.deepEqual(
    validateVoiceChatAudio({ name: "question.m4a", type: "application/octet-stream", size: 2048 }),
    { ok: true, contentType: "audio/mp4" }
  );
});
