import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

import { LOCAL_TRANSLATION_MODELS } from "@/constants/localModels";
import { createLocalModelDownload, getLocalModelStatus } from "@/lib/local-model.native";

const mockModel = LOCAL_TRANSLATION_MODELS[0];
const mockFiles = new Map<
    string,
    { size: number | bigint; lastModified?: number | bigint; text?: string }
>();
const mockWrite = jest.fn<(uri: string, contents: string) => Promise<void>>();
let mockAvailableDiskSpace: number | bigint = Number.MAX_SAFE_INTEGER;
let mockDownloadProgressEvents: {
    bytesWritten: number | bigint;
    totalBytes: number | bigint;
}[] = [];
let mockDownloadedFileSize: number | bigint = mockModel.sizeBytes;
let mockDownloadedFileLastModified: number | bigint = 1_000;

jest.mock("expo-file-system", () => {
    class MockDirectory {
        uri = "file:///cache/local-models";
        create() {}
    }

    class MockFile {
        uri: string;

        constructor(parent: string | MockDirectory, name?: string) {
            this.uri = name
                ? `${typeof parent === "string" ? parent : parent.uri}/${name}`
                : String(parent);
        }

        get exists() {
            return mockFiles.has(this.uri);
        }
        get size() {
            return mockFiles.get(this.uri)?.size ?? 0;
        }
        get lastModified() {
            if (!this.exists) {
                return null;
            }
            return mockFiles.get(this.uri)?.lastModified ?? 1_000;
        }

        async text() {
            const contents = mockFiles.get(this.uri)?.text;
            if (contents === undefined) throw new Error("File not found");
            return contents;
        }

        write(contents: string) {
            return mockWrite(this.uri, contents);
        }
        delete() {
            mockFiles.delete(this.uri);
        }
        move(destination: MockFile) {
            mockFiles.set(destination.uri, mockFiles.get(this.uri)!);
            this.delete();
        }

        static createDownloadTask(
            _url: string,
            destination: MockFile,
            options?: {
                onProgress?: (progress: {
                    bytesWritten: number | bigint;
                    totalBytes: number | bigint;
                }) => void;
            },
        ) {
            return {
                async downloadAsync() {
                    for (const progressEvent of mockDownloadProgressEvents) {
                        options?.onProgress?.(progressEvent);
                    }
                    mockFiles.set(destination.uri, {
                        size: mockDownloadedFileSize,
                        lastModified: mockDownloadedFileLastModified,
                    });
                    return destination;
                },
                release() {},
            };
        }
    }

    return {
        Directory: MockDirectory,
        File: MockFile,
        Paths: {
            cache: "file:///cache",
            get availableDiskSpace() {
                return mockAvailableDiskSpace;
            },
        },
    };
});

describe("local model download verification", () => {
    beforeEach(() => {
        mockFiles.clear();
        mockWrite.mockReset();
        mockAvailableDiskSpace = Number.MAX_SAFE_INTEGER;
        mockDownloadProgressEvents = [];
        mockDownloadedFileSize = mockModel.sizeBytes;
        mockDownloadedFileLastModified = 1_000;
        jest.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(null, {
                headers: { "x-linked-etag": mockModel.sha256 },
            }),
        );
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("waits for the verification record to persist before reporting a downloaded model", async () => {
        let finishWrite!: () => void;
        let markWriteStarted!: () => void;
        const writeStarted = new Promise<void>((resolve) => {
            markWriteStarted = resolve;
        });
        const pendingWrite = new Promise<void>((resolve) => {
            finishWrite = resolve;
        });
        mockWrite.mockImplementation(async (uri, contents) => {
            markWriteStarted();
            await pendingWrite;
            mockFiles.set(uri, { size: contents.length, text: contents });
        });

        let settled = false;
        const result = createLocalModelDownload(jest.fn(), mockModel.id)
            .start()
            .then((status) => {
                settled = true;
                return status;
            });

        await writeStarted;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(settled).toBe(false);

        finishWrite();
        await expect(result).resolves.toMatchObject({
            isDownloaded: true,
            downloadedBytes: mockModel.sizeBytes,
        });
    });

    it("rejects the download and cleans up stranded model files when persisting its verification record fails", async () => {
        mockWrite.mockRejectedValue(new Error("Disk write failed"));

        await expect(createLocalModelDownload(jest.fn(), mockModel.id).start()).rejects.toThrow(
            "Disk write failed",
        );
        expect(mockFiles.size).toBe(0);
    });

    it("waits for finalization cleanup before resolving cancel", async () => {
        let finishWrite!: () => void;
        let markWriteStarted!: () => void;
        const writeStarted = new Promise<void>((resolve) => {
            markWriteStarted = resolve;
        });
        const pendingWrite = new Promise<void>((resolve) => {
            finishWrite = resolve;
        });
        mockWrite.mockImplementation(async (uri, contents) => {
            markWriteStarted();
            await pendingWrite;
            mockFiles.set(uri, { size: contents.length, text: contents });
        });

        const download = createLocalModelDownload(jest.fn(), mockModel.id);
        const startPromise = download.start();

        await writeStarted;

        let cancelResolved = false;
        const cancelPromise = download.cancel().then(() => {
            cancelResolved = true;
        });

        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(cancelResolved).toBe(false);

        finishWrite();
        await cancelPromise;
        expect(cancelResolved).toBe(true);
        await expect(startPromise).rejects.toMatchObject({ name: "AbortError" });
        expect(mockFiles.size).toBe(0);
    });

    it("normalizes BigInt byte counts and timestamps from expo-file-system", async () => {
        const halfBytes = Math.floor(mockModel.sizeBytes / 2);
        mockAvailableDiskSpace = BigInt(mockModel.sizeBytes + 2 * 1024 * 1024 * 1024);
        mockDownloadedFileSize = BigInt(mockModel.sizeBytes);
        mockDownloadedFileLastModified = BigInt(1_700_000_000_000);
        mockDownloadProgressEvents = [
            {
                bytesWritten: BigInt(halfBytes),
                totalBytes: BigInt(mockModel.sizeBytes),
            },
            {
                bytesWritten: BigInt(mockModel.sizeBytes),
                totalBytes: BigInt(mockModel.sizeBytes),
            },
        ];
        mockWrite.mockImplementation(async (uri, contents) => {
            mockFiles.set(uri, { size: BigInt(contents.length), text: contents });
        });

        const onProgress = jest.fn();
        const status = await createLocalModelDownload(onProgress, mockModel.id).start();

        expect(onProgress).toHaveBeenNthCalledWith(1, {
            downloadedBytes: halfBytes,
            expectedBytes: mockModel.sizeBytes,
            phase: "downloading",
        });
        expect(onProgress).toHaveBeenNthCalledWith(2, {
            downloadedBytes: mockModel.sizeBytes,
            expectedBytes: mockModel.sizeBytes,
            phase: "finalizing",
        });
        expect(status).toEqual({
            supported: true,
            isDownloaded: true,
            downloadedBytes: mockModel.sizeBytes,
            expectedBytes: mockModel.sizeBytes,
            availableBytes: mockModel.sizeBytes + 2 * 1024 * 1024 * 1024,
        });

        await expect(getLocalModelStatus(mockModel.id)).resolves.toEqual(status);
    });
});
