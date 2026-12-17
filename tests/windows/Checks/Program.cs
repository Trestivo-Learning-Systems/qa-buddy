static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Windows confirmation or identity check failed");
}

// Two traversals of the 3-second tree seen in the field. Measure discovery
// separately from checking a positive result a second time.
var budget = new ConfirmationBudget(0, 6000);
Check(budget.CanStart(6150, false));
budget.Record(3000);
Check(budget.CanStart(9300, true));
budget.Record(3000);
Check(budget.WithinLimit(12300) && budget.ScanMs == 6000 && budget.Scans == 2);
Check(!budget.CanStart(12300, false) && budget.CanStart(12300, true));
Check(!budget.CanStart(21000, true) && !new ConfirmationBudget(0, 14000).WithinLimit(22000));
var cells = Enumerable.Repeat(("Text", "Cell"), 5000);
var rows = cells.Append(("Text", "Operator"));
Check(IdentityCheck.Evidence(rows, "Operator", "Expired") == "matched");
Check(IdentityCheck.Evidence(rows.Append(("Text", "Operator")), "Operator", "Expired") == "ambiguous");
Check(IdentityCheck.Evidence(rows.Append(("Text", "Expired")), "Operator", "Expired") == "expired");
Check(IdentityCheck.Evidence(cells.Append(("Edit", "Operator")), "Operator", null) == "missing");
Check(IdentityCheck.Evidence([("Text", "Operator (unknown)")], "Operator", null) == "ambiguous");
Check(IdentityCheck.Evidence([("Text", "Session expired")], "Operator", "expired") == "expired");
Check(IdentityCheck.FromOwner("matched", "missing", false) == "ownerMatched");
Check(IdentityCheck.FromOwner("matched", "missing", true) == "chainMatched");
Check(IdentityCheck.FromOwner("missing", "matched", true) == "ownerMissing");
Check(IdentityCheck.FromOwner("matched", "expired", true) == "ownerExpired");
Check(IdentityCheck.FromOwner("ambiguous", "missing", false) == "ownerAmbiguous");
Console.WriteLine("Passed large identity inventory, owner evidence, ambiguity, expiry and slow confirmation checks.");
