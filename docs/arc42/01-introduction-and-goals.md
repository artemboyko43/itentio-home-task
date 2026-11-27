# 1. What this is for

Someone financing invoices needs a live answer: how much of this program is still free?

When an invoice is approved, we reserve part of the program's credit limit. When it is repaid, we put that amount back. Treasury can raise or cut the limit. Treasury can also send a picture of which invoices it thinks are still open. If we reserved or released something after that picture was taken, we keep our version.

Four things matter more than the rest:

- Two people cannot spend the same remaining capacity.
- Sending the same reserve or release again returns the first answer and does not move the money twice.
- 100.00 EUR (`10000`) reserves 108.55 USD (`10855`). Releasing it gives back exactly `10855`.
- A bad treasury message is set aside. A short database outage does not throw a good message away.

## Who cares

The approval system calls us over HTTP. Treasury calls us over Kafka. An operator wants to know the process is up, and later wants a ledger row that explains a balance. A reviewer should be able to open the reserve transaction and the snapshot rule and see the idea without a walkthrough.
