# Document signing

A person uploads their signing certificate once, in **Settings > Signing**,
and then signs PDFs from the files table, a document's panel or the viewer's
header. A signature can carry a timestamp, and a document can get a timestamp
without a signature. The **Signing** page in the sidebar signs a PDF from the
person's computer without storing it.

## What a signature is

The backend writes a PAdES baseline signature (`/SubFilter
/ETSI.CAdES.detached`): a CMS `SignedData` over the PDF's byte range, with the
signing-certificate-v2 attribute and the certificate chain from the uploaded
file. With a timestamp the signature is PAdES B-T: the timestamp token is an
unsigned attribute of the signer. "Timestamp only" adds a document timestamp
(`/Type /DocTimeStamp`, `/SubFilter /ETSI.RFC3161`).

Every signature is an incremental update. The bytes already in the file are
never rewritten, so signatures the document carried before stay valid, and a
second person can sign after the first.

A certificate kept in a `.p12` or `.pfx` file makes an advanced electronic
signature based on a qualified certificate (in Czech law, *uznávaný
elektronický podpis*). A qualified electronic signature needs the private key
on a qualified signature creation device, a smart card or a token, and such a
key cannot be exported into a file. The certificate's QcStatements extension
tells the two apart; the settings page shows "Qualified certificate" from it.

## What is stored

| Data | Where | Protection |
| --- | --- | --- |
| PKCS#12 file | `user_signing_certificates.encrypted_pkcs12` | AES-256-GCM, key from `MCP_CONNECTORS_ENCRYPTION_SECRET` or `USER_API_KEYS_ENCRYPTION_SECRET` |
| Certificate password | `user_signing_certificates.encrypted_password` | Same encryption; stored only when the person asks, otherwise typed for each signature |
| Timestamp authority password | `user_signing_settings.encrypted_tsa_password` | Same encryption |
| Whether signatures get a timestamp | `user_signing_settings.add_timestamp` | Not secret |
| Signature style and image | `user_signing_settings.style`, `signature_image` | Not secret |

Both tables are reachable by the service role only. The API never returns the
PKCS#12 file or either password. Routes that store or use a key carry
`requireMfaIfEnrolled`.

Rotating the encryption secret makes stored certificates unreadable. The
person then removes the certificate and uploads it again.

A `.p12` file exported without a password is uploaded with the password field
left empty. Programs protect such a file either with the empty string or with
no password bytes, and `openPkcs12` tries both. The row then holds the empty
string in `encrypted_password` (the encryption of an empty value), the API
reports `has_password: false`, and signing never asks for a password.

Only certificates kept in a file are supported. A key on a smart card or a
USB token cannot leave the device, so it cannot sign on the server.

## Placing the visible signature

The Sign dialog shows the page beside the options. Dragging across the page
with a mouse or a pen marks a field and the signature fills it; a click or a
tap moves the box to that point. The box can then be dragged, resized by its
corner, moved with the arrow keys and resized with Shift and the arrow keys.
A finger's swipe on the page scrolls the dialog, so on a touch screen the
field is placed with a tap and the corner handle. The placement is sent as
fractions of the page, and the server draws the signature into that rectangle.

## What is shown first

Signing asks for three things: where the signature goes, which certificate
signs, and its password when none is saved. The dialog shows those. **Advanced**
holds the rest: whether the result is a new version or a copy, the reason and
the place, and the document timestamp without a signature.

The dialog does not ask about the timestamp. Every signature gets one unless
the person turns **Add a timestamp to every signature** off in the settings.
A sign request that leaves `timestamp` out follows that setting; the web app
always leaves it out.

The settings page follows the same rule. Certificates and the signature's
look are open; the text lines, the border and the background sit under
**More options**, and the timestamp switch and authority under **Advanced**. A link to
`/settings/signing#timestamps`, as settings search produces, opens Advanced.

## Where the signed file goes

- A PDF gets the signed file as its next version (`document_versions.source =
  'signed'`), or as a copy in the same project folder.
- A Word document is signed as its PDF rendition. The signed PDF is saved as a
  copy, because a PDF cannot be a version of a `.docx`.
- A document with an open draft is refused until the draft is saved or
  discarded.

## Signing a file that is not stored

**Signing** in the sidebar (`/signing`, under Projects) takes a PDF from the
person's computer, chosen or dropped on the page, and opens the same Sign
dialog on it. The pages are drawn from the file in the browser. On **Sign**
the file is sent to `POST /signing/files/sign`, signed in memory with the
stored certificate, the person's signature style and their timestamp
authority, and the answer is the signed PDF, which the browser downloads as
"Name (signed).pdf". **Timestamp only** does the same through
`POST /signing/files/timestamp`.

Nothing of the file is kept: no document or version row, nothing in storage,
and the responses are `no-store`. The file's name is not sent to the server
at all; the browser names the download. The audit log gets one event
(`file.signed` or `file.timestamped`) that names the certificate and
says `stored: false`, and has no title and no document.

The file travels base64-encoded in a JSON body, so a PDF signed this way can
be at most 30 MB (`MAX_UNSAVED_PDF_BYTES`). A larger one is uploaded to a
project and signed there. Only PDFs are taken: turning a Word file into a PDF
needs the stored document.

Signing is not offered to the assistant as a tool. A signature is the
person's legal act, so only the person starts it.

## Timestamp authorities

Until a person enters an authority of their own, timestamps come from
Sectigo's qualified service at `https://timestamp.sectigo.com/qualified`
(`DEFAULT_TIMESTAMP_AUTHORITY_URL` in `signing.tsa.ts`). It needs no account
and answers SHA-256, SHA-384 and SHA-512 requests. Sectigo's fair-use policy
asks for at least 15 seconds between two requests, so the backend spaces
requests to that host: a second one inside the interval waits for its turn,
and one that would wait over a minute is refused with a sentence saying so.
The spacing is kept per backend process.

**Custom** in the settings takes any other RFC 3161 address, with HTTP Basic
authentication when a user name is saved. Requests go through the same
destination guard as MCP connectors, so an address inside the deployment's
private network is refused. Addresses of other services:

| Service | Address |
| --- | --- |
| PostSignum, prepaid package | `https://www3.postsignum.cz/TSS/TSS_user/` |
| PostSignum, flat rate | `https://tsa.postsignum.cz:444/TSS/HttpTspServer/` |
| PostSignum, test | `https://demo.postsignum.cz:444/DEMO-TSS/HttpTspServer/` |
| DigiCert, not qualified | `http://timestamp.digicert.com` |

**Test** in the settings asks the saved authority for one timestamp and
reports the time it returned; a paid service counts that request.

PostSignum serves its port-444 addresses with a TLS certificate issued under
its own root, which Node does not ship. The backend therefore trusts
`backend/assets/tsa-roots/postsignum-root-qca-4.pem` (SHA-256
`AC7F7862…987E77F0`, the file PostSignum publishes) for timestamp requests
and for nothing else. To support another authority with a private chain, add
its root to that directory as a `.pem` file.

PostSignum answers a wrong password with a refusal whose text reads "not
authenticated"; the backend reports it the same way as an HTTP 401.

I.CA's `tsa.ica.cz` asks for a TLS client certificate during the handshake.
The backend cannot present one, so I.CA timestamps are not supported.

## The mark in the files list

A file that carries an electronic signature shows a small seal beside its
name in every files list; a file that carries a document timestamp alone
shows a stamp. The tooltip gives the number of signatures.

The mark says that the file contains a signature. The list checks nothing
else and the tooltip says so; the document's details do (next section).

`backend/src/lib/pdfSignatures.ts` counts the signature dictionaries in the
raw bytes (a `/ByteRange` that starts at 0; `/SubFilter /ETSI.RFC3161` marks
a document timestamp). The count is stored in `document_version_signatures`,
one row per version that carries any, and is written at three points: when an
upload is stored, when Mike signs or timestamps a file, and when the text
extraction job reads a version, which covers every other way a file arrives.
The files list reads the row of each document's current version.

PDFs stored before this existed get their mark from a one-off run that reads
each stored PDF once:

```bash
npm run backfill:document-signatures --prefix backend
```

## Checking signatures

Opening a PDF's details shows "Signature Data" under the document data when
the version on view carries a signature or a document timestamp. For each
one it says whether it holds, who signed and when, of what kind the signature
is, who issued the certificate, and whether the timestamp holds, is a
qualified one and who issued it. `GET /signing/documents/:id/validation`
(`?version_id=` for a version other than the current one) serves it to anyone
who may read the document.

The checks follow the ones the European Commission's DSS library makes (ETSI
EN 319 102-1), written here in TypeScript so that no document leaves the
server and no Java service runs beside it:

1. **The bytes.** The signature's byte range must be the whole file up to its
   own end with one gap, and the gap must hold exactly the signature's hex
   string. The CMS signature is verified with the signer's key, and the digest
   it signs must be the digest of those bytes.
2. **The time.** A signature timestamp is verified the same way and must
   cover the signature value; a later document timestamp counts for the
   signatures it covers. A valid timestamp fixes when the signature existed.
   Without one the signer's own clock is shown, marked as such, and the
   certificate is judged as of today.
3. **Trust.** The certificate must lead to a service on the EU trusted lists
   that was supervised or accredited at that time: an authority of type
   `CA/QC` or `CA/PKC` for signatures, `TSA/…` for timestamps. An issuer must
   be a certification authority, and a timestamp's certificate must be one
   issued for timestamping.
4. **Revocation.** The issuer's OCSP responder is asked; when the
   certificate names none or it gives no answer, the revocation list (CRL)
   the certificate points at is read. An OCSP answer must be signed by the
   issuer or a responder it delegated, a list by the issuer, and both must be
   current. A certificate revoked after the proven time of signing does not
   invalidate the signature.

   Issuers drop expired certificates from what they publish. For a
   certificate that has expired since the signature was made, "not revoked"
   therefore counts only when the issuer says since when it keeps expired
   certificates (OCSP archive cutoff, `ExpiredCertsOnCRL`). Otherwise the
   signature could not be verified, as with other validators that find no
   revocation data in the file.

A failed check makes the signature **invalid**; a check that could not be
made (lists out of reach, an unknown issuer, no answer about revocation, an
expired certificate with no timestamp) leaves it **could not be verified**,
with the reason in a sentence.

The kind of signature follows Czech law (Act No. 297/2016 Coll.):

| Shown as | When |
| --- | --- |
| Qualified electronic signature | The certificate declares itself qualified, its issuer is listed as `CA/QC`, and the certificate says the key is in a qualified device. |
| Recognized electronic signature | A qualified certificate without that statement. |
| Advanced electronic signature | Any other certificate. |

A certificate issued for seals (QcType `eseal`) is called a seal. A timestamp
is qualified when its authority is listed as `TSA/QTST`. A "simple"
electronic signature is never reported: a signature made with a certificate
is at least an advanced one in form, and whether its certificate can be
trusted is what the status says.

The trusted lists are downloaded on first use from the address the European
Commission's list of lists gives for each country, kept in memory, refreshed
once a day, and a country that did not answer is asked again every hour (its
earlier data stays in use). The first check after a restart waits for the
download, at most 30 seconds. Lists and revocation answers are fetched
through the guarded egress, as every address that comes from an uploaded file
is.

What this does not do, and a full validator does:

- The XML signature of a trusted list is not verified. The lists are trusted
  because they are read over TLS from the addresses the Commission publishes;
  a list published over plain HTTP (Slovakia's) is not read at all, so
  certificates from there show as not trusted.
- Revocation is asked of the signer's and the timestamp unit's certificate
  only, not of the certificates above them, and always from the issuer
  today. Revocation data embedded in the file (PAdES B-LT) is not read, so a
  signature whose certificate has expired mostly shows as could not be
  verified even when the file carries the proof. A list larger than 20 MB or
  signed by a key other than the issuer's is not read.
- The qualifiers a trusted list can attach to a service (for example that
  its certificates are in a qualified device although they do not say so) are
  not applied, so such a signature shows as recognized, not qualified.
- A timestamp is judged at its own time. An expired timestamp unit whose key
  was later compromised would need a newer archive timestamp to tell.
- Content added after the last signature is reported as a fact
  (`modified_after_signing`), without judging what it changed.

## Limits

- RSA and elliptic-curve keys. The digest follows the key: SHA-256, or
  SHA-384 and SHA-512 for P-384 and P-521.
- No long-term validation data (PAdES B-LT): the signature embeds no OCSP
  responses or CRLs. A validator fetches revocation data itself.
- An encrypted PDF is refused. Remove its password first.
- PDFs up to 80 MB, or 30 MB for a file that is not stored. Certificate
  files up to 100 KB, ten certificates per person.

## Code

`backend/src/modules/signing/` holds the feature; its facade
(`signing.service.ts`) lists the topic files; validation is
`signing.validation.ts` over `signing.verify.ts`, `signing.trust.ts` and
`signing.revocation.ts`. Document access and version
writes stay in `modules/documents/` (`documents.signing.ts`, and
`documents.signatures.ts` for the mark). The web client
is `frontend/src/app/components/signing/` (`SignLocalFile.tsx` is the
Signing page) and the three sections under
`frontend/src/app/components/settings/Signing*.tsx`.
