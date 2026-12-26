# Issues to open on GitHub (one each, label `forkcast` on the one you demo)

## 1. Coupon is applied after VAT
A ₦500 coupon on a ₦10,500 basket charges VAT on ₦10,500 instead of ₦10,000. Customers pay ₦37.50 too much. Failing test: `coupon is taken off before VAT` in test/cart.test.js.

## 2. Splitting a bill loses a kobo
`splitBill(100, 3)` returns three parts of ₦33.33, which add up to ₦99.99. The parts should always add up to the bill exactly, with the leftover kobo going to the first people. Failing tests: `split parts always add up to the bill` and `split of 10 kobo between 4 people` in test/money.test.js.

## 3. Same-day cut-off uses the server's clock
`isBeforeSameDayCutoff` uses `getHours()`, so on a UTC server an order at 2:30 pm Lagos time still shows "Arrives today". It must use Lagos time (UTC+1). Failing test: `2:30 pm in Lagos is after the cut-off` in test/delivery.test.js.
