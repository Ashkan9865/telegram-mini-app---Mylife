/**
 * Hardened Google Drive Backup Web App for Life & Trading Control Center
 *
 * SETUP (once):
 * 1. Create a dedicated folder in Google Drive and copy its FOLDER_ID from the URL.
 * 2. Open Apps Script -> Project Settings -> Script Properties and add:
 *      - BACKUP_SECRET : a long random secret (MUST match `wrangler secret put GDRIVE_BACKUP_SECRET`)
 *      - FOLDER_ID     : the exact Google Drive folder ID
 * 3. Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone (required for Cloudflare Worker POST; protected by BACKUP_SECRET)
 * 4. Copy the Web App `/exec` URL into `wrangler secret put GDRIVE_WEBHOOK_URL`.
 *
 * NOTE: Google Apps Script Web Apps do NOT expose custom HTTP headers in `doPost(e)`,
 * so `secret` is transmitted inside the JSON POST body over HTTPS and verified in constant time.
 */

var MAX_FILES_PER_BACKUP = 30;
var MAX_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MB safety guard

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function timingSafeEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function sanitizeName(name) {
  return String(name || "backup.txt")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .slice(0, 120);
}

function getOrCreateDateFolder(rootFolder, dateStr) {
  var safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ? dateStr
    : Utilities.formatDate(new Date(), "GMT+3:30", "yyyy-MM-dd");

  var existing = rootFolder.getFoldersByName(safeDate);
  return existing.hasNext() ? existing.next() : rootFolder.createFolder(safeDate);
}

function upsertFile(folder, fileName, content, mimeType, overwrite, encoding) {
  if (overwrite) {
    var existing = folder.getFilesByName(fileName);
    while (existing.hasNext()) {
      existing.next().setTrashed(true);
    }
  }
  // Binary files (full_backup_*.json.gz) arrive base64-encoded (Phase 12).
  var blob = encoding === "base64"
    ? Utilities.newBlob(Utilities.base64Decode(content), mimeType || "application/octet-stream", fileName)
    : Utilities.newBlob(content, mimeType || "text/plain;charset=utf-8", fileName);
  return folder.createFile(blob);
}

function doGet() {
  return jsonOutput({ ok: false, error: "Method not allowed" });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    return jsonOutput({ ok: false, error: "Backup already in progress (lock timeout)" });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOutput({ ok: false, error: "Empty request body" });
    }
    if (e.postData.contents.length > MAX_TOTAL_BYTES) {
      return jsonOutput({ ok: false, error: "Payload exceeds maximum size limit" });
    }

    var props = PropertiesService.getScriptProperties();
    var expectedSecret = props.getProperty("BACKUP_SECRET") || "";
    var folderId = props.getProperty("FOLDER_ID") || "";

    if (!expectedSecret || !folderId) {
      return jsonOutput({ ok: false, error: "Script properties BACKUP_SECRET / FOLDER_ID not configured" });
    }

    var data = JSON.parse(e.postData.contents);
    if (!data || !timingSafeEquals(String(data.secret || ""), expectedSecret)) {
      return jsonOutput({ ok: false, error: "Unauthorized" });
    }

    var files = data.files;
    if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES_PER_BACKUP) {
      return jsonOutput({ ok: false, error: "Invalid files array" });
    }

    var rootFolder = DriveApp.getFolderById(folderId);
    var dayFolder = getOrCreateDateFolder(rootFolder, String(data.folder_date || ""));
    var overwrite = data.mode !== "snapshot";
    var savedNames = [];

    for (var i = 0; i < files.length; i++) {
      var item = files[i];
      if (!item || typeof item.name !== "string" || typeof item.content !== "string") {
        continue;
      }
      var safeFileName = sanitizeName(item.name);
      var mimeType = typeof item.mimeType === "string" ? item.mimeType : "text/csv;charset=utf-8";
      upsertFile(dayFolder, safeFileName, item.content, mimeType, overwrite, item.encoding);
      savedNames.push(safeFileName);
    }

    return jsonOutput({
      ok: true,
      folder: dayFolder.getName(),
      saved: savedNames.length,
      files: savedNames,
      exported_at: String(data.exported_at || new Date().toISOString())
    });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
