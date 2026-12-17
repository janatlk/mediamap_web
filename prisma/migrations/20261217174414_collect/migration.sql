-- CreateTable
CREATE TABLE "collect_projects" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "autoRun" BOOLEAN NOT NULL DEFAULT false,
    "since" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "collect_sources" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "projectId" INTEGER NOT NULL,
    "platform" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" DATETIME,
    "lastStatus" TEXT,
    "lastError" TEXT,
    "cursor" TEXT,
    CONSTRAINT "collect_sources_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "collect_projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "collect_queries" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "projectId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "expression" TEXT NOT NULL,
    "wordForms" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collect_queries_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "collect_projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "collect_runs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "projectId" INTEGER NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'running',
    "startedBy" TEXT,
    "found" INTEGER NOT NULL DEFAULT 0,
    "kept" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "log" TEXT,
    CONSTRAINT "collect_runs_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "collect_projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "collect_records" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "projectId" INTEGER NOT NULL,
    "sourceId" INTEGER NOT NULL,
    "externalId" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "publishedAt" DATETIME,
    "collectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "textOriginal" TEXT NOT NULL,
    "textNormalized" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "languageConfidence" REAL NOT NULL,
    "languageManual" BOOLEAN NOT NULL DEFAULT false,
    "authorLabel" TEXT,
    "metrics" TEXT,
    "media" TEXT,
    "parentId" INTEGER,
    "queryId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'new',
    "fingerprint" TEXT NOT NULL,
    "simhash" TEXT NOT NULL,
    "duplicateOfId" INTEGER,
    CONSTRAINT "collect_records_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "collect_projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "collect_records_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "collect_sources" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "collect_records_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "collect_records" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "collect_records_duplicateOfId_fkey" FOREIGN KEY ("duplicateOfId") REFERENCES "collect_records" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "collect_categories" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "parentId" INTEGER,
    "position" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "collect_categories_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "collect_categories" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "collect_guidelines" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "version" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "collect_annotations" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "recordId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "userEmail" TEXT NOT NULL,
    "categories" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'human',
    "guideline" TEXT,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collect_annotations_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "collect_records" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "collect_sources_projectId_idx" ON "collect_sources"("projectId");

-- CreateIndex
CREATE INDEX "collect_queries_projectId_idx" ON "collect_queries"("projectId");

-- CreateIndex
CREATE INDEX "collect_runs_projectId_startedAt_idx" ON "collect_runs"("projectId", "startedAt");

-- CreateIndex
CREATE INDEX "collect_records_projectId_publishedAt_idx" ON "collect_records"("projectId", "publishedAt");

-- CreateIndex
CREATE INDEX "collect_records_projectId_fingerprint_idx" ON "collect_records"("projectId", "fingerprint");

-- CreateIndex
CREATE INDEX "collect_records_projectId_status_idx" ON "collect_records"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "collect_records_sourceId_externalId_key" ON "collect_records"("sourceId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "collect_guidelines_version_key" ON "collect_guidelines"("version");

-- CreateIndex
CREATE INDEX "collect_annotations_recordId_idx" ON "collect_annotations"("recordId");
