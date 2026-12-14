import "server-only";
import {randomUUID} from "node:crypto";
import {DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client} from "@aws-sdk/client-s3";
import {getSignedUrl} from "@aws-sdk/s3-request-presigner";
import {MAX_LEAFLET_BYTES} from "@gotujto/convex/lib/leafletLimits";

const r2 = new S3Client({
    region: "auto",
    endpoint: `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!},
    // Browser uploads have no body when the PUT is signed, so do not sign an empty-body checksum.
    requestChecksumCalculation: "WHEN_REQUIRED",
});

const URL_TTL_SECONDS = 6 * 24 * 60 * 60;

function bucket() {
    const name = process.env.R2_LEAFLET_BUCKET_NAME || process.env.R2_BUCKET_NAME;
    if (!name) throw new Error("Nie skonfigurowano magazynu R2.");
    return name;
}

export async function signLeafletR2(key: string) {
    if (!/^leaflets\/[0-9a-f-]{36}\.pdf$/i.test(key)) throw new Error("Nieprawidłowy identyfikator gazetki.");
    const Bucket = bucket();
    const [readUrl, deleteUrl] = await Promise.all([
        getSignedUrl(r2, new GetObjectCommand({Bucket, Key: key}), {expiresIn: URL_TTL_SECONDS}),
        getSignedUrl(r2, new DeleteObjectCommand({Bucket, Key: key}), {expiresIn: URL_TTL_SECONDS}),
    ]);
    return {key, readUrl, deleteUrl};
}

export async function prepareLeafletR2(fileName: string, size: number) {
    if (!fileName.toLowerCase().endsWith(".pdf") || fileName.length > 200 || !Number.isSafeInteger(size) || size <= 0 || size > MAX_LEAFLET_BYTES) {
        throw new Error("Wybierz plik PDF o rozmiarze maksymalnie 45 MiB.");
    }
    const key = `leaflets/${randomUUID()}.pdf`;
    const [r2File, uploadUrl] = await Promise.all([
        signLeafletR2(key),
        getSignedUrl(r2, new PutObjectCommand({Bucket: bucket(), Key: key, ContentType: "application/pdf", ContentLength: size}), {expiresIn: 10 * 60}),
    ]);
    return {r2File, uploadUrl};
}
