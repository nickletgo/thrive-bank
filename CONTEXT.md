# Thrive Bank

Thrive Bank is a family learning system where children practice earning, saving, and spending symbolic value under consistent adult guidance.

## Language

**Star**:
The household's positive whole-number unit of earned value. A Star belongs to one Child Profile, cannot be transferred, expire, or be confiscated, and cannot be spent before it is earned.
_Avoid_: Point, coin, money

**Household**:
The private family boundary that owns its child profiles, star ledgers, catalog, and redemptions. Nothing is shared across households; permanent Household deletion erases the boundary and all data it owns.
_Avoid_: Family account, tenant

**Child Profile**:
A household-unique display name and complete learning record for one child. It contains no legal identity, age data, or child credentials. Archiving requires all Tentative Actions and pending Redemptions to be resolved; it then prevents new activity while preserving history and allowing restoration. The same child in another household has a separate child profile and ledger.
_Avoid_: Child account, user

**Guardian**:
A verified adult authorized to guide children in one or more isolated Households. In MVP, each Household has exactly one Guardian. Product copy may say “parent,” but the domain does not assume a particular family relationship.
_Avoid_: Parent, admin, adult user

**Household Owner**:
The sole MVP Guardian responsible for the Household and its rules. The Household Owner cannot leave the Household; they may permanently delete it.
_Avoid_: Super admin, primary parent

**Star Ledger**:
The authoritative history of a Child Profile's earned, reserved, redeemed, and corrected stars within one household.
_Avoid_: Balance, wallet, account

**Available Stars**:
The stars a Child Profile may currently redeem, excluding stars reserved by pending Redemptions.
_Avoid_: Balance, total stars

**Reserved Stars**:
The stars committed to pending Redemptions and unavailable for another use until Fulfillment or Redemption Cancellation.
_Avoid_: Held balance, pending spend

**Tentative Stars**:
The stars proposed by unsynced offline awards. They remain separate from Available Stars and cannot fund a Redemption until accepted by the server.
_Avoid_: Offline balance, pending stars

**Catalog Reward**:
A Household Owner-defined non-cash entitlement with a star price, such as choosing dessert or an activity. A child with enough Available Stars may redeem an active Catalog Reward without case-by-case adult denial. Price changes and normal removal are announced immediately and take effect only in the next Earning Period. Removal never cancels an existing Redemption.
_Avoid_: Perk, prize, catalog item

**Reward Suspension**:
The Household Owner's immediate block on new Redemptions of an unsafe or impossible Catalog Reward. Existing Redemptions remain household promises.
_Avoid_: Removal, deletion, disable

**Earning Period**:
The interval between scheduled weekly Bank Day boundaries. It advances even when the family misses the review.
_Avoid_: Week, pay period

**Bank Day**:
The required weekly in-person review completed separately for each Child Profile and recorded by the Guardian. Completion requires reviewing earned stars, every pending Redemption, Available and Reserved Stars, and upcoming Catalog changes, then recording one child choice to keep stars or redeem. A missed Bank Day becomes overdue; one catch-up reviews all activity since that child's last completed Bank Day. Redemption remains available outside Bank Day.
_Avoid_: Payday, settlement, weekly allowance

**Purchase Contribution**:
A Guardian-recorded use of stars toward a real-world purchase. It stores the confirmed star amount and item price, not who proposed the amount. Its rounded cash value may cover all or part of the item price but cannot exceed it; Thrive Bank does not return cash change.
_Avoid_: Cash-out, withdrawal, purchase reward

**Conversion Rate**:
The Household Owner's once-set MVP rule for translating stars into the Household's single currency. Each Purchase Contribution rounds its total cash value to the nearest minor currency unit and records that value. Neither the currency nor rate can change after household setup.
_Avoid_: Exchange rate, star price

**Award Warning Threshold**:
The Household Owner's star amount at which a Star Award opens a review dialog showing the child, amount, and note. The Guardian must then use a separate amount-specific confirmation action. The warning does not require another person and never caps an award.
_Avoid_: Award limit, maximum stars

**Redemption**:
A Guardian-recorded exchange for a Child Profile with enough Available Stars. A pending Redemption reserves its stars, may include an optional fulfillment note, and remains visible until Fulfillment or Redemption Cancellation.
_Avoid_: Purchase, withdrawal, payout

**Fulfillment**:
The delivery of the outcome promised by a Redemption.
_Avoid_: Completion, payment

**Redemption Cancellation**:
A Guardian-confirmed termination of an unfulfilled Redemption that releases its reserved stars and records a reason. The Guardian may fulfill or cancel a Household Redemption.
_Avoid_: Refund, undo redemption

**Ledger Entry**:
An attributed server-accepted event that changes or explains a Child Profile's position in the Star Ledger. An offline action remains Tentative until the server accepts it.
_Avoid_: Transaction, edit

**Tentative Action**:
A locally visible offline Guardian action awaiting server reconciliation. It has no authoritative effect until revalidated and accepted. Causal order is preserved, and rejection remains visible with a reason while orphaned dependents are also rejected. Conflicts never create child debt.
_Avoid_: Pending entry, draft, synced action

**Correction**:
A reasoned reversal of an erroneous Ledger Entry, preserving the original in history. The Guardian may correct any entry. If erroneous stars fund an unfulfilled Redemption, that Redemption is visibly cancelled before the entry is reversed. A Correction never claws back a fulfilled outcome or creates child debt. Negative Star Awards are never allowed; stars can be removed only by Redemption or a valid Correction.
_Avoid_: Delete, overwrite, adjustment

**Error Acknowledgment**:
A visible record of an adult ledger mistake that can no longer be reversed because the affected stars funded a fulfilled outcome. It does not change the child's balance.
_Avoid_: Write-off, forgiveness, hidden correction

**Star Award**:
A Guardian-recorded addition of any positive whole-star amount to a Child Profile, with a required short note that explains why. MVP does not distinguish a prior promise from after-the-fact recognition.
_Avoid_: Earning Agreement, Recognition, bonus

**Star Award preset**:
A Guardian-saved Star amount and short note for one Child Profile. Selecting a preset fills the Award form without granting Stars. The Guardian may revise the preset during Bank Day. A revision applies the next time the Guardian selects the preset and does not change any Ledger Entry.
