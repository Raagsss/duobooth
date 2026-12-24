# Security Specification — Duo Booth Firestore Rules

## 1. Data Invariants
1. **Admin-only template catalog**: Only a verified admin (`email == "raghavrana970@gmail.com"` with `email_verified == true`, or a UID present in `/admins/{uid}`) may create, update, or delete `/templates/{templateId}` or `/templates/{templateId}/imageChunks/{chunkId}`.
2. **Public non-PII catalog**: `/templates/{templateId}`, `/templates/{templateId}/imageChunks/{chunkId}`, and `/feedback/{feedbackId}` contain zero PII (no emails, phone numbers, or addresses) and may be read by all visitors.
3. **Immutable authorship & timestamps**: `ownerUid`, `authorUid`, and `createdAt` cannot be modified after creation. `createdAt` must equal `request.time` on create; `updatedAt` must equal `request.time` on update.
4. **Master Gate for imageChunks**: Every write to `/templates/{templateId}/imageChunks/{chunkId}` verifies the parent template document exists (via `existsAfter` on atomic create batches or `exists` on updates) and restricts `ownerUid == request.auth.uid`.
5. **Verified user reviews**: Only Google-verified signed-in users (`request.auth.token.email_verified == true`) can create `/feedback/{feedbackId}`, and `authorUid` must match `request.auth.uid`. Only the author or an admin may delete a feedback document; feedback cannot be edited to spoof ratings or messages.
6. **PII isolation**: `/admins/{userId}` holds admin email and is strictly restricted so only the matching owner (`request.auth.uid == userId`) or an existing admin can read it. Non-admins cannot create, update, or delete `/admins/{userId}`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with `PERMISSION_DENIED`)
1. **Unauthenticated template create**: `{ name: "Hack", ownerId: "x", ... }` with `auth = null`.
2. **Non-admin verified user template create**: `{ name: "Spam", ownerUid: "user1", ... }` with `email = "other@gmail.com", email_verified = true`.
3. **Email-spoofed unverified admin**: `{ name: "Spoof", ... }` with `email = "raghavrana970@gmail.com", email_verified = false`.
4. **Shadow/ghost field on template create**: valid admin payload plus `isFeatured: true`.
5. **Oversized document ID poisoning**: `templates/` + 200-char ID or invalid chars `bad/id$!`.
6. **Slot array overflow**: template create with `slots` array containing 13+ items.
7. **Owner UID spoofing on template create**: admin sets `ownerUid: "someone-else"`.
8. **Immutable field tamper on template update**: admin attempts to change `createdAt` or `ownerUid`.
9. **Client timestamp forgery**: `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`.
10. **Chunk size poisoning**: `imageChunks/0` with `data.size() > 240000` or `index: 9`.
11. **Out-of-range feedback rating**: `{ name: "Alex", rating: 6, message: "Great app", mode: "solo", authorUid: uid, createdAt: request.time }`.
12. **Self-promotion to admin**: non-admin attempts `setDoc(doc(db, 'admins', uid), { uid, email: ..., createdAt: request.time })`.
