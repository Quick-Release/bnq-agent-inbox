import type { Attachment } from "postal-mime";
import { cleanFilename } from "./display.ts";
import { attachmentKey } from "./mail-keys.ts";
import { sha256 } from "./mime.ts";

export interface AttachmentRecord {
  readonly attachment_index: number;
  readonly r2_key: string;
  /** The decoded filename as supplied by the parser, before display clean-up. */
  readonly filename: string | null;
  readonly declared_type: string;
  readonly size: number;
  readonly sha256: string;
  readonly risky: boolean;
  readonly scan_state: "not_scanned";
  /**
   * A `message/rfc822` part nested deeper than the parser follows
   * (`maxRfc822NestingDepth`): kept whole as this attachment, so its text is
   * hidden from the body (ADR 0007, `hidden_nested_message`).
   */
  readonly rfc822_depth_exceeded: boolean;
}

const RISKY_EXTENSIONS = new Set([
  // Executables, scripts, installers and shortcuts.
  "exe", "com", "dll", "msi", "msp", "scr", "cpl", "bat", "cmd", "ps1", "psm1", "vbs", "vbe",
  "js", "jse", "wsf", "wsh", "hta", "sh", "bash", "zsh", "py", "pl", "rb", "php",
  "elf", "app", "apk", "jar", "dmg", "pkg", "deb", "rpm", "lnk", "reg", "wasm",
  "msix", "msixbundle", "appx", "appxbundle", "chm", "url", "scf", "iqy", "slk", "xll", "one",
  // Macro-capable Office files, including legacy binary formats.
  "doc", "dot", "xls", "xlt", "xla", "ppt", "pot", "pps", "ppa",
  "docm", "dotm", "xlsm", "xltm", "xlam", "xlsb", "pptm", "potm", "ppsm", "ppam", "sldm",
  // Archives and compressed files.
  "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "cab", "iso", "img", "vhd", "vhdx",
  // HTML and SVG.
  "html", "htm", "xhtml", "shtml", "mht", "mhtml", "svg", "svgz",
]);

const RISKY_TYPES = new Set([
  "application/x-msdownload", "application/x-dosexec", "application/x-msdos-program",
  "application/vnd.microsoft.portable-executable", "application/x-executable",
  "application/x-sh", "text/x-shellscript", "application/javascript", "text/javascript",
  "application/java-archive", "application/vnd.android.package-archive", "application/wasm",
  "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
  "application/x-msi", "application/x-ms-installer",
  "application/zip", "application/x-zip-compressed", "application/x-zip", "application/x-compressed", "application/vnd.rar", "application/x-rar-compressed",
  "application/x-7z-compressed", "application/x-tar", "application/gzip", "application/x-gzip",
  "application/x-bzip2", "application/x-xz", "application/zstd", "application/vnd.ms-cab-compressed",
  "application/x-iso9660-image", "text/html", "application/xhtml+xml", "image/svg+xml",
]);

const MACRO_OFFICE_TYPE = /^application\/vnd\.ms-(?:word|excel|powerpoint)\.[\w.]+\.macroenabled\.12$/;

/**
 * Both signals come from the sender and are used only for the label. The
 * extension is read from the name agents see (`cleanFilename`), after dropping
 * what Windows ignores when saving: an NTFS stream suffix (`x.exe::$DATA`) and
 * trailing dots and spaces (`x.exe.`).
 */
export const isRiskyAttachment = (filename: string | null, mimeType: string): boolean => {
  const name = cleanFilename(filename ?? "").value.toLowerCase().replace(/:.*$/su, "").replace(/[.\s]+$/u, "");
  const extension = /\.([a-z0-9]+)$/.exec(name)?.[1];
  return (extension !== undefined && RISKY_EXTENSIONS.has(extension)) ||
    RISKY_TYPES.has(mimeType) || MACRO_OFFICE_TYPE.test(mimeType);
};

export const storeAttachments = async (
  bucket: R2Bucket,
  inboxId: string,
  messageId: string,
  attachments: ReadonlyArray<Attachment>,
): Promise<AttachmentRecord[]> => {
  const records: AttachmentRecord[] = [];
  for (const [index, { filename, mimeType, content, rfc822DepthExceeded }] of attachments.entries()) {
    // PostalMime returns ArrayBuffers and uses a Uint8Array for calendar
    // parts. Pass either directly to the digest and R2 (spike 0003).
    if (typeof content === "string") throw new Error("Expected binary attachment content");
    const key = attachmentKey(inboxId, messageId, index);
    const hash = await sha256(content);
    await bucket.put(key, content);
    records.push({
      attachment_index: index,
      r2_key: key,
      filename,
      declared_type: mimeType,
      size: content.byteLength,
      sha256: hash,
      risky: isRiskyAttachment(filename, mimeType),
      scan_state: "not_scanned",
      rfc822_depth_exceeded: rfc822DepthExceeded === true,
    });
  }
  return records;
};
