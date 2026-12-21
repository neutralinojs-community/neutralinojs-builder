const fs = require("fs");
const path = require("path");
const https = require("https");
const crypto = require("crypto");
const { URL } = require("url");
const logger = require("../../../utils/logger");

const DEFAULT_TOOL_TAG = process.env.NEU_APPIMAGETOOL_TAG || "1.9.1";
const DEFAULT_RUNTIME_TAG = process.env.NEU_APPIMAGE_RUNTIME_TAG || "20251108";
const TOOL_REPO = "AppImage/appimagetool";
const RUNTIME_REPO = "AppImage/type2-runtime";
const MAX_REDIRECTS = 5;
const ALLOWED_HOSTS = new Set([
    "github.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com",
    "release-assets.githubusercontent.com"
]);

const TOOL_SHA256 = {
    "1.9.1:appimagetool-x86_64.AppImage": "ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0",
    "1.9.1:appimagetool-aarch64.AppImage": "f0837e7448a0c1e4e650a93bb3e85802546e60654ef287576f46c71c126a9158",
    "1.9.1:appimagetool-armhf.AppImage": "42b61cba5495d8aaf418a5c9a015a49b85ad92efabcbd3c341f1540440e4e23d",
    "1.9.1:appimagetool-i686.AppImage": "7ad9ff47c203aae0149b18f6df9e3018b2e2f470ea644a0413e3ded39e9e3bdb"
};

const RUNTIME_SHA256 = {
    "20251108:runtime-x86_64": "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d",
    "20251108:runtime-aarch64": "00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444",
    "20251108:runtime-armhf": "e9060d37577b8a29914ec12d8740add24e19ff29012fb1fa0f60daf62db0688d",
    "20251108:runtime-i686": "e72ea0b140a0a16e680713238a6f30aad278b62c4ca17919c554864124515498"
};

function getBinaryName(arch) {
    switch (arch) {
        case "x64":
        case "x86_64": return "appimagetool-x86_64.AppImage";
        case "arm64":
        case "aarch64": return "appimagetool-aarch64.AppImage";
        case "armhf":
        case "arm": return "appimagetool-armhf.AppImage";
        case "ia32":
        case "i686": return "appimagetool-i686.AppImage";
        default: throw new Error(`Unsupported architecture for appimagetool: ${arch}`);
    }
}

function getRuntimeName(arch) {
    switch (arch) {
        case "x64":
        case "x86_64": return "runtime-x86_64";
        case "arm64":
        case "aarch64": return "runtime-aarch64";
        case "armhf":
        case "arm": return "runtime-armhf";
        case "ia32":
        case "i686": return "runtime-i686";
        default: throw new Error(`Unsupported architecture for AppImage runtime: ${arch}`);
    }
}

function isAllowedHost(hostname) {
    if (ALLOWED_HOSTS.has(hostname)) return true;
    return hostname.endsWith(".githubusercontent.com");
}

function assertAllowedUrl(urlString) {
    let parsed;
    try {
        parsed = new URL(urlString);
    } catch {
        throw new Error(`Invalid download URL: ${urlString}`);
    }
    if (parsed.protocol !== "https:") {
        throw new Error(`Refusing non-HTTPS download URL: ${urlString}`);
    }
    if (!isAllowedHost(parsed.hostname)) {
        throw new Error(`Refusing download from untrusted host: ${parsed.hostname}`);
    }
    return parsed;
}

function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash("sha256");
        const stream = fs.createReadStream(filePath);
        stream.on("error", reject);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("end", () => resolve(hash.digest("hex")));
    });
}

function normalizeChecksum(value) {
    return String(value).trim().toLowerCase().replace(/^sha256:/, "");
}

function expectedChecksum(tag, name, checksums, envName) {
    const envValue = process.env[envName];
    if (envValue && envValue.trim()) {
        return normalizeChecksum(envValue);
    }
    const key = `${tag}:${name}`;
    if (checksums[key]) {
        return normalizeChecksum(checksums[key]);
    }
    throw new Error(
        `No SHA-256 checksum configured for ${name} (${tag}). ` +
        `Set ${envName} to verify this download, or use a pinned release with built-in checksums.`
    );
}

function downloadFile(url, destPath, redirectCount = 0) {
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = assertAllowedUrl(url);
        } catch (error) {
            return reject(error);
        }

        const tempPath = `${destPath}.tmp`;
        const cleanup = () => fs.existsSync(tempPath) && fs.unlinkSync(tempPath);

        const request = https.get(parsed, (response) => {
            if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
                response.resume();
                if (redirectCount >= MAX_REDIRECTS) {
                    return reject(new Error(`Too many redirects while downloading ${url}`));
                }
                const nextUrl = new URL(response.headers.location, parsed).toString();
                return downloadFile(nextUrl, destPath, redirectCount + 1).then(resolve).catch(reject);
            }

            if (response.statusCode !== 200) {
                response.resume();
                return reject(new Error(`Failed to download file. HTTP Status: ${response.statusCode}`));
            }

            const file = fs.createWriteStream(tempPath);
            response.pipe(file);

            file.on("finish", () => {
                file.close(() => {
                    try {
                        fs.renameSync(tempPath, destPath);
                        resolve(destPath);
                    } catch (error) {
                        cleanup();
                        reject(error);
                    }
                });
            });

            file.on("error", (error) => { cleanup(); reject(error); });
            response.on("error", (error) => { cleanup(); reject(error); });
        });

        request.on("error", (error) => { cleanup(); reject(error); });
    });
}

function isValidFile(filePath, minimumSize) {
    if (!fs.existsSync(filePath)) return false;
    try {
        const stats = fs.statSync(filePath);
        return stats.isFile() && stats.size >= minimumSize;
    } catch {
        return false;
    }
}

async function verifyFile(filePath, checksum, label) {
    const actual = await sha256File(filePath);
    if (actual !== checksum) {
        throw new Error(
            `SHA-256 mismatch for ${label}. Expected ${checksum}, got ${actual}.`
        );
    }
}

async function ensureDownloaded({ name, url, destPath, minimumSize, checksum, label }) {
    if (isValidFile(destPath, minimumSize)) {
        try {
            await verifyFile(destPath, checksum, `${label} cache`);
            logger.info(`Using cached ${label} at: ${destPath}`);
            return;
        } catch (error) {
            logger.warn(`Cached ${label} failed verification. Re-downloading...`);
            fs.unlinkSync(destPath);
        }
    } else if (fs.existsSync(destPath)) {
        logger.warn(`Cached ${label} appears invalid. Re-downloading...`);
        fs.unlinkSync(destPath);
    }

    logger.info(`Downloading ${label} from ${url}...`);
    await downloadFile(url, destPath);

    if (!isValidFile(destPath, minimumSize)) {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        throw new Error(`Downloaded ${label} is invalid or incomplete.`);
    }

    try {
        await verifyFile(destPath, checksum, label);
    } catch (error) {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        throw error;
    }

    fs.chmodSync(destPath, 0o755);
    logger.info(`${label} downloaded and verified: ${destPath}`);
}

async function getAppImageTool(arch = process.arch) {
    const binaryName = getBinaryName(arch);
    const runtimeName = getRuntimeName(arch);

    const downloadDir = path.join(process.cwd(), ".neu-builder-cache");
    const binaryPath = path.join(downloadDir, binaryName);
    const runtimePath = path.join(downloadDir, runtimeName);

    fs.mkdirSync(downloadDir, { recursive: true });

    const toolChecksum = expectedChecksum(
        DEFAULT_TOOL_TAG,
        binaryName,
        TOOL_SHA256,
        "NEU_APPIMAGETOOL_SHA256"
    );
    const runtimeChecksum = expectedChecksum(
        DEFAULT_RUNTIME_TAG,
        runtimeName,
        RUNTIME_SHA256,
        "NEU_APPIMAGE_RUNTIME_SHA256"
    );

    await ensureDownloaded({
        name: binaryName,
        url: `https://github.com/${TOOL_REPO}/releases/download/${encodeURIComponent(DEFAULT_TOOL_TAG)}/${binaryName}`,
        destPath: binaryPath,
        minimumSize: 1_000_000,
        checksum: toolChecksum,
        label: "appimagetool"
    });

    await ensureDownloaded({
        name: runtimeName,
        url: `https://github.com/${RUNTIME_REPO}/releases/download/${encodeURIComponent(DEFAULT_RUNTIME_TAG)}/${runtimeName}`,
        destPath: runtimePath,
        minimumSize: 500_000,
        checksum: runtimeChecksum,
        label: "AppImage runtime"
    });

    return { toolPath: binaryPath, runtimePath };
}

module.exports = {
    getAppImageTool
};
