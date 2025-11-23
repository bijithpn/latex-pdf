/*
  latex-to-pdf-server.js
  Revised: robust pdflatex handling — treat PDF presence as success even when pdflatex returns non-zero.
*/

const express = require("express");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const multer = require("multer");

const app = express();
const port = 3000;

app.use(express.json({ limit: "2mb" }));
app.use(express.text({ type: ["text/plain", "application/x-latex"] }));

// JSON parsing error handler
app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({
      error:
        "Invalid JSON payload. Ensure LaTeX strings are escaped or send as text/plain.",
    });
  }
  next();
});

const upload = multer({ dest: os.tmpdir() });

const safeRmFile = (p) => {
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch (e) {
    /* ignore */
  }
};
const safeRmDir = (d) => {
  try {
    if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  } catch (e) {
    /* ignore */
  }
};

app.get("/", (req, res) => res.send("LaTeX -> PDF conversion service"));

// Core runner that writes stdout/stderr to logPath and resolves if PDF exists
function runPdflatex(texPath, tempDir, pdfPath, logPath) {
  return new Promise((resolve, reject) => {
    execFile(
      "pdflatex",
      ["-interaction=nonstopmode", `-output-directory=${tempDir}`, texPath],
      { timeout: 120000 }, // 2 minutes safety
      (error, stdout, stderr) => {
        try {
          // Always write stdout/stderr into the log file for diagnostics
          const combined = [
            "=== pdflatex STDOUT ===\n",
            stdout || "",
            "\n\n=== pdflatex STDERR ===\n",
            stderr || "",
            "\n\n=== node error object ===\n",
            error ? error.stack || String(error) : "none",
          ].join("");
          try {
            fs.writeFileSync(logPath, combined, "utf8");
          } catch (werr) {
            /* ignore */
          }

          const pdfExists = fs.existsSync(pdfPath);
          if (pdfExists) return resolve({ ok: true, stdout, stderr });

          // No PDF produced — return helpful rejection including stdout/stderr
          const err = new Error("pdflatex failed and no PDF produced");
          err.stdout = stdout;
          err.stderr = stderr;
          err.childError = error;
          return reject(err);
        } catch (outerErr) {
          return reject(outerErr);
        }
      }
    );
  });
}

// Normalize incoming latex string (if JSON was used and double-escaped)
function normalizeLatexFromBody(body) {
  if (!body) return null;
  if (typeof body === "string" && body.trim().length > 0) return body;
  if (body && typeof body === "object" && typeof body.latex_code === "string") {
    // Best-effort: convert double-escaped backslashes to single (handles common Postman / JSON mistakes).
    // NOTE: this can break intended `\\` uses; prefer sending raw text/plain.
    return body.latex_code.replace(/\\\\/g, "\\");
  }
  return null;
}

app.post("/convert", async (req, res) => {
  const latex_code = normalizeLatexFromBody(req.body);
  if (!latex_code)
    return res.status(400).json({
      error:
        'latex_code required in request body (text/plain or JSON { "latex_code": "..." })',
    });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "latex-"));
  const jobname = "output";
  const texPath = path.join(tempDir, `${jobname}.tex`);
  const pdfPath = path.join(tempDir, `${jobname}.pdf`);
  const logPath = path.join(tempDir, `${jobname}.log`);
  const auxPath = path.join(tempDir, `${jobname}.aux`);

  try {
    fs.writeFileSync(texPath, latex_code, "utf8");

    await runPdflatex(texPath, tempDir, pdfPath, logPath);

    if (!fs.existsSync(pdfPath)) {
      const logContent = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf8")
        : "no log";
      return res
        .status(500)
        .json({ error: "PDF not produced", log: logContent });
    }

    const pdfData = fs.readFileSync(pdfPath);
    const pdfBase64 = pdfData.toString("base64");

    res.status(200).json({ message: "PDF generated", pdf_base64: pdfBase64 });
  } catch (err) {
    const logContent = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, "utf8")
      : err && err.stdout
      ? String(err.stdout)
      : "no log available";
    res.status(500).json({
      error: "LaTeX compilation failed",
      details: String(err.message || err),
      log: logContent,
    });
  } finally {
    safeRmFile(texPath);
    safeRmFile(pdfPath);
    safeRmFile(logPath);
    safeRmFile(auxPath);
    safeRmDir(tempDir);
  }
});

app.post("/upload-tex-and-convert", upload.single("file"), async (req, res) => {
  if (!req.file)
    return res
      .status(400)
      .json({ error: 'No file uploaded under form field "file"' });

  const uploadedFilePath = req.file.path;
  const originalName = req.file.originalname || "uploaded.tex";
  const jobname = path.parse(originalName).name || "output";

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "latex-upload-"));
  const texPath = path.join(tempDir, `${jobname}.tex`);
  const pdfPath = path.join(tempDir, `${jobname}.pdf`);
  const logPath = path.join(tempDir, `${jobname}.log`);
  const auxPath = path.join(tempDir, `${jobname}.aux`);

  try {
    const latex_code = fs.readFileSync(uploadedFilePath, "utf8");
    fs.writeFileSync(texPath, latex_code, "utf8");

    await runPdflatex(texPath, tempDir, pdfPath, logPath);

    if (!fs.existsSync(pdfPath)) {
      const logContent = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf8")
        : "no log";
      return res
        .status(500)
        .json({ error: "PDF not produced", log: logContent });
    }

    const pdfData = fs.readFileSync(pdfPath);
    res.status(200).json({
      message: "PDF generated",
      pdf_base64: pdfData.toString("base64"),
    });
  } catch (err) {
    const logContent = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, "utf8")
      : err && err.stdout
      ? String(err.stdout)
      : "no log available";
    res.status(500).json({
      error: "LaTeX compilation failed",
      details: String(err.message || err),
      log: logContent,
    });
  } finally {
    safeRmFile(uploadedFilePath);
    safeRmFile(texPath);
    safeRmFile(pdfPath);
    safeRmFile(logPath);
    safeRmFile(auxPath);
    safeRmDir(tempDir);
  }
});

app.listen(port, () =>
  console.log(`Server listening on http://localhost:${port}`)
);
