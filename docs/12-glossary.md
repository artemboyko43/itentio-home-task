# 12. Words we use

| Word | Meaning |
|---|---|
| Program | One financing facility. One currency, one credit limit, one reserved total |
| Minor unit | The smallest piece of a currency. `10000` EUR is 100.00 euro. `10855` USD is 108.55 dollars |
| Availability | Limit minus what is reserved. It can go negative after treasury cuts the limit |
| Reservation | One life for an invoice on a program. Release frees the whole amount. The API will not reserve that invoice id again. A later snapshot can reopen it |
| Ledger | The list that explains every change to the reserved total or the limit. Rows are only added |
| `seq` | The order of ledger rows. A bigger number is newer |
| Idempotency key | The caller's key, 8 to 200 characters. Scoped by who called, the method, and the path |
| Limit sequence | Treasury's order for limit messages on one program |
| Snapshot sequence | Treasury's order for full pictures of outstanding invoices. Separate from the limit sequence |
| `asOf` | The moment the snapshot describes. Treasury must already have ingested everything up to that moment. Anything we did strictly after it stays. A later message cannot move this moment backwards |
| Inbox | One row per treasury event. Applied, ignored because it was old, or failed |
| Dead letter | The topic where we put a message that can never be applied |
| Quote | A price check. It does not reserve anything |
| Use case | One thing the service does, such as reserve an invoice or apply a snapshot. It lives in `src/application` |
| Port | An interface a use case needs from outside, such as `AccountStore`. It lives in `src/application/ports` |
| Adapter | The code that fills a port with a real tool, such as `PrismaAccountStore`. It lives in `src/infrastructure` |
| Composition root | The place that decides which adapter fills which port. Here that is `src/bootstrap` |
