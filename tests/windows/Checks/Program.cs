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
Check(IdentityCheck.LinkFailure(0, 1) == "ownerAbsent");
Check(IdentityCheck.LinkFailure(2, 1) == "ownerDifferent");
Check(IdentityCheck.LinkFailure(1, 1) == null);
Check(IdentityCheck.VisibilityFailure(false, false, false) == "rootHidden");
Check(IdentityCheck.VisibilityFailure(false, true, true) == "rootMinimized");
Check(IdentityCheck.VisibilityFailure(true, false, false) == "intermediateHidden");
Check(IdentityCheck.VisibilityFailure(true, true, true) == "intermediateMinimized");
Check(IdentityCheck.VisibilityFailure(true, false, true) == "intermediateMinimized");
Check(IdentityCheck.VisibilityFailure(false, true, false) == null);
Check(IdentityCheck.VisibilityFailure(true, true, false) == null);
foreach (string? visibility in new string?[] { "intermediateHidden", "intermediateMinimized", null })
{
    Check(IdentityCheck.IntermediateOwner(1, 1, visibility) == (true, visibility));
    Check(IdentityCheck.IntermediateOwner(0, 1, visibility) == (false, "intermediateOwnerAbsent"));
    Check(IdentityCheck.IntermediateOwner(2, 1, visibility) == (false, "intermediateOwnerDifferent"));
}
Check(IdentityCheck.Observation(0, false, false) == "notObserved");
Check(IdentityCheck.Observation(0, false, true) == "unknown");
Check(IdentityCheck.Observation(1, true, false) == "observed");
Check(IdentityCheck.Observation(1, false, false) == "unknown");
Check(IdentityCheck.Observation(2, true, false) == "unknown");
Console.WriteLine("Passed identity evidence, owner links, visibility, observation, ambiguity, expiry and slow checks.");

var us = System.Globalization.CultureInfo.GetCultureInfo("en-US");
var gb = System.Globalization.CultureInfo.GetCultureInfo("en-GB");
Check(DateReceipt.Canonical("04/17/1988", us, false) == "1988-04-17");
Check(DateReceipt.Canonical("4/17/1988", us, false) == "1988-04-17");
Check(DateReceipt.Canonical("17/04/1988", gb, false) == "1988-04-17");
Check(DateReceipt.Canonical("1988-04-17", gb, false) == "1988-04-17");
Check(DateReceipt.Canonical("4/17/1988 12:00:00 AM", us, true) == "1988-04-17");
Check(DateReceipt.Canonical("4/18/1988", us, true) != "1988-04-17");
foreach (var invalid in new[] { null, "", "2/29/2025", "4/17/88", "4/17/1988 12:00:01 AM", "1988-04-17Z", "17/04/1988", "123" })
    Check(DateReceipt.Canonical(invalid, us, true) == null);
Check(DateReceipt.Canonical("4/17/1988 12:00:00 AM", us, false) == null);
