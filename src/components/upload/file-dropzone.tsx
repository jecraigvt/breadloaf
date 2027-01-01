"use client";

import { useCallback, useState } from "react";
import { useDropzone, type FileRejection } from "react-dropzone";
import { Upload, FileImage, FileText } from "lucide-react";
import { FILE_DROPZONE_ACCEPT } from "@/lib/document-file-types";

interface FileDropzoneProps {
  onFile: (file: File) => void;
  // When provided, multi-select is enabled and 2+ files go here instead
  onFiles?: (files: File[]) => void;
}

function rejectionMessage(rejections: FileRejection[]): string {
  const first = rejections[0];
  if (!first) return "That file could not be added.";
  const codes = first.errors.map((err) => err.code);
  if (codes.includes("file-too-large")) {
    return `${first.file.name} is over the 100 MB upload limit.`;
  }
  if (codes.includes("file-invalid-type")) {
    return `${first.file.name} is not a supported file type. Supported audio includes M4A, MP3, WAV, AAC, OGG, FLAC, AIFF, Opus, and WebM.`;
  }
  return first.errors[0]?.message || `Could not attach ${first.file.name}.`;
}

export function FileDropzone({ onFile, onFiles }: FileDropzoneProps) {
  const [rejectionError, setRejectionError] = useState<string | null>(null);

  const onDrop = useCallback(
    (acceptedFiles: File[], rejectedFiles: FileRejection[]) => {
      if (rejectedFiles.length > 0) {
        setRejectionError(rejectionMessage(rejectedFiles));
      } else {
        setRejectionError(null);
      }
      if (acceptedFiles.length === 0) return;
      if (acceptedFiles.length > 1 && onFiles) {
        onFiles(acceptedFiles);
      } else {
        onFile(acceptedFiles[0]);
      }
    },
    [onFile, onFiles]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: FILE_DROPZONE_ACCEPT,
    maxSize: 100 * 1024 * 1024,
    multiple: Boolean(onFiles),
  });

  return (
    <div className="space-y-2">
      <div
        {...getRootProps()}
        className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
          isDragActive
            ? "border-green-500 bg-green-50"
            : "border-stone-300 hover:border-green-400 hover:bg-stone-50"
        }`}
      >
        <input {...getInputProps()} />
        <Upload
          size={32}
          className={`mx-auto mb-3 ${
            isDragActive ? "text-green-600" : "text-stone-400"
          }`}
        />
        <p className="text-stone-600 font-medium">
          {isDragActive
            ? onFiles ? "Drop files here" : "Drop file here"
            : onFiles ? "Tap to choose files" : "Tap to choose a file"}
        </p>
        <p className="text-stone-400 text-sm mt-1">
          {onFiles ? "or drag and drop — multiple files welcome" : "or drag and drop"}
        </p>
        <div className="flex items-center justify-center gap-4 mt-3 text-xs text-stone-400">
          <span className="flex items-center gap-1">
            <FileImage size={14} /> Images
          </span>
          <span className="flex items-center gap-1">
            <FileText size={14} /> PDF, Word, Excel, Audio, Video
          </span>
          <span>Max 100MB</span>
        </div>
      </div>
      {rejectionError && (
        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {rejectionError}
        </p>
      )}
    </div>
  );
}
