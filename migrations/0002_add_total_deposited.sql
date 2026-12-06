-- Paper trading: track total cash ever deposited so P&L % can be
-- measured against deposits, not just the starting balance.
-- ALTER TABLE ... ADD COLUMN is safe on a table that already has its
-- row: existing rows get the DEFAULT (the ₹1,00,000 starting cash).
ALTER TABLE paper_account ADD COLUMN total_deposited_inr REAL NOT NULL DEFAULT 100000;
