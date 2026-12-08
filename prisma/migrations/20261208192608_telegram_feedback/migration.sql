-- CreateTable
CREATE TABLE "feedback" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "lang" TEXT NOT NULL DEFAULT 'ru',
    "text" TEXT NOT NULL,
    "replyTo" TEXT NOT NULL,
    "reply" TEXT,
    "repliedAt" DATETIME,
    "repliedById" INTEGER,
    "delivered" BOOLEAN NOT NULL DEFAULT false,
    "deliveredAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "feedback_delivered_repliedAt_idx" ON "feedback"("delivered", "repliedAt");
