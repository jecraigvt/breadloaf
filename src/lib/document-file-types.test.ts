import assert from "node:assert/strict";
import test from "node:test";
import {
  DOC_TYPE,
  FILE_DROPZONE_ACCEPT,
  SUPPORTED_UPLOAD_TYPES,
  XLS_TYPE,
  isAnalyzableMimeType,
  resolveSupportedFileType,
} from "./document-file-types";

test("every accepted upload type has an analysis path", () => {
  for (const type of Array.from(SUPPORTED_UPLOAD_TYPES)) {
    assert.equal(isAnalyzableMimeType(type), true, `${type} has no analysis path`);
  }
  for (const type of Object.keys(FILE_DROPZONE_ACCEPT)) {
    assert.equal(isAnalyzableMimeType(type), true, `${type} has no picker analysis path`);
  }
});

test("legacy Office extensions recover generic browser MIME types", () => {
  assert.equal(resolveSupportedFileType("application/octet-stream", "rules.doc"), DOC_TYPE);
  assert.equal(resolveSupportedFileType("", "accounts.xls"), XLS_TYPE);
});

test("PowerPoint is refused because no extraction path exists", () => {
  assert.equal(
    resolveSupportedFileType("application/vnd.ms-powerpoint", "slides.ppt"),
    null
  );
  assert.equal(
    resolveSupportedFileType(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "slides.pptx"
    ),
    null
  );
});

test("phone audio recordings resolve as audio across common MIME aliases", () => {
  assert.equal(resolveSupportedFileType("", "Board Meeting.m4a"), "audio/mp4");
  assert.equal(resolveSupportedFileType("application/octet-stream", "Board Meeting.m4a"), "audio/mp4");
  assert.equal(resolveSupportedFileType("video/mp4", "Board Meeting.m4a"), "audio/mp4");
  assert.equal(resolveSupportedFileType("audio/mp4a-latm", "Board Meeting.m4a"), "audio/mp4");
  assert.equal(resolveSupportedFileType("audio/x-aac", "meeting.aac"), "audio/x-aac");
  assert.equal(resolveSupportedFileType("audio/vnd.dlna.adts", "meeting.aac"), "audio/aac");
  assert.equal(resolveSupportedFileType("", "meeting.flac"), "audio/flac");
  assert.equal(resolveSupportedFileType("", "meeting.opus"), "audio/opus");
  assert.equal(resolveSupportedFileType("audio/webm;codecs=opus", "memo.webm"), "audio/webm");
  assert.equal(resolveSupportedFileType("audio/x-unknown", "notes.pdf"), null);
});
