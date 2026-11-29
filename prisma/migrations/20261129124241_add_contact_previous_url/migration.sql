-- CreateTable
CREATE TABLE "ContactPreviousUrl" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "profileUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContactPreviousUrl_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ContactPreviousUrl_profileUrl_key" ON "ContactPreviousUrl"("profileUrl");

-- CreateIndex
CREATE INDEX "ContactPreviousUrl_contactId_idx" ON "ContactPreviousUrl"("contactId");

-- AddForeignKey
ALTER TABLE "ContactPreviousUrl" ADD CONSTRAINT "ContactPreviousUrl_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
