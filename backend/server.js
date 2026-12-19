const express = require("express");
const multer = require("multer");
const cors = require("cors");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const IS_VERCEL = Boolean(process.env.VERCEL);
const STORAGE_ROOT = IS_VERCEL
  ? path.join("/tmp", "storage")
  : path.join(__dirname, "..", "storage");
const META_PATH = IS_VERCEL
  ? path.join("/tmp", "metadata.json")
  : path.join(__dirname, "metadata.json");

const REQUIRED_BUCKETS = [
  { name: "bucket-akademik", fungsi: "Penyimpanan data mahasiswa" },
  { name: "bucket-dosen", fungsi: "Penyimpanan data dosen" },
  { name: "bucket-materi", fungsi: "Penyimpanan materi perkuliahan" },
  { name: "bucket-administrasi", fungsi: "Dokumen administrasi" },
  { name: "bucket-arsip", fungsi: "Penyimpanan arsip akademik" },
];

const DEFAULT_FOLDERS = {
  "bucket-akademik": [
    "Data_Mahasiswa",
    "Data Nilai",
    "Kartu_Rencana_Studi",
    "Transkrip_Nilai",
  ],
  "bucket-dosen": ["Data_Dosen", "RPS", "Materi_Pengajaran"],
  "bucket-materi": ["Semester_1", "Semester_3", "Semester_5"],
  "bucket-administrasi": ["Surat_Keputusan", "Keuangan", "Persuratan"],
  "bucket-arsip": ["Laporan_Akademik", "Akreditasi", "Dokumentasi"],
};

const ALLOWED_EXT = new Set([".pdf", ".docx", ".xlsx", ".jpg", ".jpeg"]);

function ensureInitialStructure() {
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });

  let meta = { buckets: {} };
  if (fs.existsSync(META_PATH)) {
    try {
      meta = JSON.parse(fs.readFileSync(META_PATH, "utf8"));
    } catch (_) {
      meta = { buckets: {} };
    }
  }
  if (!meta.buckets) meta.buckets = {};

  for (const b of REQUIRED_BUCKETS) {
    const bPath = path.join(STORAGE_ROOT, b.name);
    fs.mkdirSync(bPath, { recursive: true });
    if (!meta.buckets[b.name]) {
      meta.buckets[b.name] = { fungsi: b.fungsi, isDefault: true };
    }
    const folders = DEFAULT_FOLDERS[b.name] || [];
    for (const f of folders) {
      fs.mkdirSync(path.join(bPath, f), { recursive: true });
    }
  }

  fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2));
  return meta;
}

function isSafeSegment(seg) {
  if (!seg || typeof seg !== "string") return false;
  if (seg.includes("..") || seg.includes("/") || seg.includes("\\"))
    return false;
  return true;
}

function sanitizeFolderPath(folderRel) {
  if (!folderRel) return "";
  const parts = String(folderRel)
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
  for (const p of parts) {
    if (p === ".." || p === ".") return null;
  }
  return parts.join("/");
}

function getDirSize(dirPath) {
  let total = 0;
  if (!fs.existsSync(dirPath)) return 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dirPath, e.name);
    if (e.isDirectory()) total += getDirSize(full);
    else if (e.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function listFoldersRecursive(baseDir, prefix = "") {
  const result = [];
  if (!fs.existsSync(baseDir)) return result;
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isDirectory()) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      result.push(rel);
      result.push(...listFoldersRecursive(path.join(baseDir, e.name), rel));
    }
  }
  return result;
}

function listFilesRecursive(bucketName, dirPath, prefix = "") {
  const files = [];
  if (!fs.existsSync(dirPath)) return files;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dirPath, e.name);
    const relFolder = prefix;
    if (e.isDirectory()) {
      const nextPrefix = prefix ? `${prefix}/${e.name}` : e.name;
      files.push(...listFilesRecursive(bucketName, full, nextPrefix));
    } else if (e.isFile()) {
      const stat = fs.statSync(full);
      files.push({
        bucket: bucketName,
        folder: relFolder,
        name: e.name,
        path: relFolder ? `${relFolder}/${e.name}` : e.name,
        size: stat.size,
        ext: path.extname(e.name).toLowerCase(),
        updatedAt: stat.mtime,
      });
    }
  }
  return files;
}

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "frontend")));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

app.get("/api/buckets", (req, res) => {
  const meta = ensureInitialStructure();
  const entries = fs
    .readdirSync(STORAGE_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const name = e.name;
      const bPath = path.join(STORAGE_ROOT, name);
      const files = listFilesRecursive(name, bPath);
      const folders = listFoldersRecursive(bPath);
      return {
        name,
        fungsi: meta.buckets[name]?.fungsi || "Bucket penyimpanan kustom",
        isDefault: Boolean(meta.buckets[name]?.isDefault),
        size: getDirSize(bPath),
        fileCount: files.length,
        folderCount: folders.length,
      };
    });

  const totalSize = entries.reduce((acc, b) => acc + b.size, 0);
  res.json({ buckets: entries, totalSize, bucketCount: entries.length });
});

app.post("/api/buckets", (req, res) => {
  const { name, fungsi } = req.body || {};
  const cleanName = String(name || "").trim();
  if (!isSafeSegment(cleanName)) {
    return res.status(400).json({ error: "Nama bucket tidak valid." });
  }
  const bPath = path.join(STORAGE_ROOT, cleanName);
  if (fs.existsSync(bPath)) {
    return res.status(409).json({ error: "Bucket sudah ada." });
  }
  fs.mkdirSync(bPath, { recursive: true });
  const meta = ensureInitialStructure();
  meta.buckets[cleanName] = {
    fungsi: fungsi || "Bucket penyimpanan kustom",
    isDefault: false,
  };
  fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2));
  res
    .status(201)
    .json({ message: "Bucket berhasil dibuat.", bucket: cleanName });
});

app.delete("/api/buckets/:name", (req, res) => {
  const name = req.params.name;
  if (!isSafeSegment(name)) {
    return res.status(400).json({ error: "Nama bucket tidak valid." });
  }
  const bPath = path.join(STORAGE_ROOT, name);
  if (!fs.existsSync(bPath)) {
    return res.status(404).json({ error: "Bucket tidak ditemukan." });
  }
  fs.rmSync(bPath, { recursive: true, force: true });
  const meta = ensureInitialStructure();
  delete meta.buckets[name];
  fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2));
  res.json({ message: `Bucket ${name} berhasil dihapus.` });
});

app.get("/api/buckets/:name/contents", (req, res) => {
  const bucket = req.params.name;
  if (!isSafeSegment(bucket))
    return res.status(400).json({ error: "Nama bucket tidak valid." });
  const bPath = path.join(STORAGE_ROOT, bucket);
  if (!fs.existsSync(bPath))
    return res.status(404).json({ error: "Bucket tidak ditemukan." });

  const folderRel = sanitizeFolderPath(req.query.folder || "");
  if (folderRel === null)
    return res.status(400).json({ error: "Path folder tidak valid." });

  const targetDir = path.join(bPath, folderRel);
  if (!fs.existsSync(targetDir))
    return res.status(404).json({ error: "Folder tidak ditemukan." });

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const folders = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const files = entries
    .filter((e) => e.isFile())
    .map((e) => {
      const st = fs.statSync(path.join(targetDir, e.name));
      return {
        name: e.name,
        size: st.size,
        ext: path.extname(e.name).toLowerCase(),
        updatedAt: st.mtime,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  res.json({
    bucket,
    folder: folderRel,
    allFolders: listFoldersRecursive(bPath),
    folders,
    files,
  });
});

app.post("/api/buckets/:name/folders", (req, res) => {
  const bucket = req.params.name;
  const { folderName, parentFolder } = req.body || {};
  if (!isSafeSegment(bucket) || !isSafeSegment(folderName)) {
    return res
      .status(400)
      .json({ error: "Nama bucket atau folder tidak valid." });
  }
  const bPath = path.join(STORAGE_ROOT, bucket);
  if (!fs.existsSync(bPath))
    return res.status(404).json({ error: "Bucket tidak ditemukan." });

  const parentRel = sanitizeFolderPath(parentFolder || "");
  if (parentRel === null)
    return res.status(400).json({ error: "Folder induk tidak valid." });

  const targetFolder = path.join(bPath, parentRel, folderName.trim());
  fs.mkdirSync(targetFolder, { recursive: true });
  res
    .status(201)
    .json({ message: "Folder berhasil dibuat.", folder: folderName.trim() });
});

app.post("/api/buckets/:name/upload", upload.array("files", 30), (req, res) => {
  const bucket = req.params.name;
  if (!isSafeSegment(bucket))
    return res.status(400).json({ error: "Nama bucket tidak valid." });
  const bPath = path.join(STORAGE_ROOT, bucket);
  if (!fs.existsSync(bPath))
    return res.status(404).json({ error: "Bucket tidak ditemukan." });

  const folderRel = sanitizeFolderPath(req.body.folder || "");
  if (folderRel === null)
    return res.status(400).json({ error: "Path folder tidak valid." });

  const targetDir = path.join(bPath, folderRel);
  fs.mkdirSync(targetDir, { recursive: true });

  const uploaded = [];
  const rejected = [];

  for (const file of req.files || []) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      rejected.push({
        name: file.originalname,
        reason: "Format harus PDF, DOCX, XLSX, atau JPG.",
      });
      continue;
    }
    const safeName = path.basename(file.originalname);
    const destPath = path.join(targetDir, safeName);
    fs.writeFileSync(destPath, file.buffer);
    uploaded.push({ name: safeName, folder: folderRel, size: file.size });
  }

  res.status(uploaded.length ? 201 : 400).json({ uploaded, rejected });
});

app.get("/api/search", (req, res) => {
  const q = String(req.query.q || "")
    .trim()
    .toLowerCase();
  const bucketFilter = String(req.query.bucket || "").trim();
  ensureInitialStructure();

  const buckets = fs
    .readdirSync(STORAGE_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => !bucketFilter || name === bucketFilter);

  let results = [];
  for (const b of buckets) {
    results.push(...listFilesRecursive(b, path.join(STORAGE_ROOT, b)));
  }

  if (q) {
    results = results.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.folder.toLowerCase().includes(q) ||
        item.bucket.toLowerCase().includes(q),
    );
  }

  res.json({ query: q, count: results.length, results });
});

app.get("/api/files/:bucket/download", (req, res) => {
  const bucket = req.params.bucket;
  if (!isSafeSegment(bucket)) return res.status(400).send("Bucket tidak valid");
  const fileRel = sanitizeFolderPath(req.query.path || "");
  if (!fileRel) return res.status(400).send("Path file tidak valid");

  const bPath = path.resolve(STORAGE_ROOT, bucket);
  const fullPath = path.resolve(bPath, fileRel);
  if (!fullPath.startsWith(bPath + path.sep))
    return res.status(403).send("Akses ditolak");
  if (!fs.existsSync(fullPath))
    return res.status(404).send("File tidak ditemukan");

  res.download(fullPath);
});

app.delete("/api/files/:bucket", (req, res) => {
  const bucket = req.params.bucket;
  if (!isSafeSegment(bucket))
    return res.status(400).json({ error: "Bucket tidak valid" });
  const fileRel = sanitizeFolderPath(req.query.path || "");
  if (!fileRel) return res.status(400).json({ error: "Path file tidak valid" });

  const bPath = path.resolve(STORAGE_ROOT, bucket);
  const fullPath = path.resolve(bPath, fileRel);
  if (!fullPath.startsWith(bPath + path.sep))
    return res.status(403).json({ error: "Akses ditolak" });
  if (!fs.existsSync(fullPath))
    return res.status(404).json({ error: "File tidak ditemukan" });

  fs.unlinkSync(fullPath);
  res.json({ message: "File berhasil dihapus." });
});

ensureInitialStructure();

module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Bucket Storage berjalan di http://localhost:${PORT}`);
  });
}
