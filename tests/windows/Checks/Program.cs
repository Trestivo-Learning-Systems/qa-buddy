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

var eligible = new TestControl("Action", "Button", false);
TestControl? Resolve(params TestControl[] children) =>
    ControlIdentity.Unique(new TestControl("Root", "Window", false, children), "Action",
        node => node.Children, node => (node.Id, node.Role, node.Password));
TestControl? Scoped(params TestControl[] children) =>
    ControlIdentity.Scoped(new TestControl("Desk", "Window", false, children), ["Desk", "Ledger", "Action"],
        node => node.Children, node => (node.Id, node.Role, node.Password), _ => { });
TestControl? Outer(string rootId, params TestControl[] children) =>
    ControlIdentity.Scoped(new TestControl(rootId, "Window", false, children), ["Desk", "Action"],
        node => node.Children, node => (node.Id, node.Role, node.Password), _ => { });
Check(Outer("Desk", eligible) == eligible);
Check(Outer("Wrong", eligible) == null);
// A late repository mapping must reject even a unique matching control on another pin.
var wrongPin = new TestControl("annexId", "Window", false, eligible with { Id = "indicatorId" });
Check(ControlIdentity.Scoped(wrongPin, ["stationId", "indicatorId"],
    node => node.Children, node => (node.Id, node.Role, node.Password),
    _ => throw new Exception("Unexpected control verification on a mismatched pin")) == null);
Check(Outer("Desk", eligible, eligible) == null);
Check(ControlIdentity.IsScopedSelector("@scope:desk/ledger/action"));
Check(ControlIdentity.IsScopedSelector("  @scope:desk/ledger/action"));
Check(!ControlIdentity.IsScopedSelector("@id:action"));
Check(!ControlIdentity.IsScopedSelector("Ledger action"));
Check(ControlIdentity.ExactName("Settled", "Settled"));
Check(!ControlIdentity.ExactName(" Settled", "Settled"));
Check(!ControlIdentity.ExactName("Settled ", "Settled"));
Check(!ControlIdentity.ExactName("settled", "Settled"));
var ledger = new TestControl("Ledger", "Window", false, eligible);
var outside = eligible with { Handle = 42 };
var other = ledger with { Id = "Other", Children = [outside] };
Check(Outer("Desk", ledger) == null);
foreach (var tree in new[] { new[] { ledger, outside }, new[] { outside, ledger } })
{
    Check(ReferenceEquals(Scoped(tree), eligible));
    Check(ReferenceEquals(Outer("Desk", tree), outside));
    Check(Resolve(tree) == null);
}
Check(Outer("Desk", ledger, outside, new TestControl("Group", "Pane", false, eligible)) == null);
Check(ReferenceEquals(Scoped(other with { Children = [ledger] }, ledger), eligible));
Check(ReferenceEquals(Scoped(other, ledger, outside), eligible));
Check(ControlIdentity.Scoped(new TestControl("Wrong", "Window", false, ledger), ["Desk", "Ledger", "Action"],
    node => node.Children, node => (node.Id, node.Role, node.Password), _ => { }) == null);
Check(Scoped(other, eligible) == null);
Check(Scoped(ledger, ledger with { Children = [] }) == null);
Check(Scoped(ledger with { Children = [eligible, eligible] }) == null);
Check(Scoped(ledger with { Role = "Pane" }) == null);
Check(Scoped(other with { Children = [ledger] }) == null);
Check(Scoped(ledger with { Password = true }) == null);
var unnamed = new TestControl("", "Pane", false, eligible);
var unknown = new TestControl(null, null, null);
Check(Resolve(unknown, eligible) == eligible);
Check(Resolve(eligible, unknown with { Children = [eligible] }) == null);
Check(Resolve(eligible with { Password = null }) == null);
Check(Resolve(new TestControl(null, null, false, eligible)) == null);
Check(Resolve(new TestControl(null, "Pane", false, eligible)) == eligible);
Check(Resolve(new TestControl("", "TitleBar", false), unnamed) == eligible);
Check(Resolve(unnamed, eligible) == null);
Check(Resolve(new TestControl("", "Custom", false, unnamed)) == null);
Check(ControlIdentity.ReadStable(() => eligible, node => node.Handle,
    (_, _) => throw new InvalidOperationException("Read with missing handle")) == null);
foreach (var (role, password) in new[] { ("Window", false), ("Edit", true), ("TitleBar", false) })
{
    var duplicate = new TestControl("Action", "Button", false);
    var blocked = new TestControl("Outer", role, password, new TestControl("Inner", "Pane", false, duplicate));
    Check(Resolve(eligible, blocked) == null);
    Check(Resolve(blocked, eligible) == null);
    Check(Resolve(blocked) == null);
    Check(Resolve(eligible, new TestControl("Action", role, password)) == null);
    Check(Resolve(eligible, new TestControl("Other", role, password)) == eligible);
}

// Mutate the tree inside the read, after a successful unique lookup.
foreach (var role in new[] { "Button", "Tab" })
{
    var original = new TestControl("Action", role, false) { Handle = 101 };
    bool? Observe(bool matches, params TestControl[] after)
    {
        TestControl[] tree = [original];
        var result = ControlIdentity.ReadStable<TestControl>(() => Resolve(tree), node => node.Handle,
            (node, handle) =>
            {
                Check(node == original && handle == 101);
                tree = after;
                return matches;
            });
        Check(tree == after);
        return result;
    }
    Check(Observe(true, original with { }) == true);
    Check(Observe(false, original) == false);
    Check(Observe(true) == null);
    Check(Observe(true, original with { Id = "Renamed" }) == null);
    Check(Observe(true, original with { Password = true }) == null);
    Check(Observe(true, original with { Handle = 202 }) == null);
    Check(Observe(false, original with { Handle = 0 }) == null);
    Check(Observe(true, original, original with { Handle = 202 }) == null);
}

// Synthetic IsWow64Process2 results, independent of the test host's architecture.
const ushort x86 = 0x014c, arm32 = 0x01c4, x64 = 0x8664, arm64 = 0xaa64;
foreach (var (machine, native, width) in new (ushort, ushort, int)[] {
    (0, x86, 4), (0, arm32, 4), (0, x64, 8), (0, arm64, 8),
    (x86, x64, 4), (x86, arm64, 4), (arm32, arm64, 4), (x64, arm64, 8),
    (0, 0, 0), (0, 0xffff, 0), (0xffff, arm64, 0), (arm32, x64, 0), (x86, 0, 0)
})
{
    Check(TabItemLayout.PointerSize(machine, native, 4) == (width == 8 ? 0 : width));
    var size = TabItemLayout.PointerSize(machine, native, 8);
    Check(size == width);
    if (size == 0) continue;
    var header = new byte[40];
    ulong address = size == 4 ? 0xf1234567UL : 0x123456789abcUL;
    TabItemLayout.WriteHeader(header, size, address, 512);
    Check(BitConverter.ToUInt32(header, 0) == 1);
    if (size == 4)
        Check(BitConverter.ToUInt32(header, 12) == address && BitConverter.ToInt32(header, 16) == 512);
    else
        Check(BitConverter.ToUInt64(header, 16) == address && BitConverter.ToInt32(header, 24) == 512);
}

sealed record TestControl(string? Id, string? Role, bool? Password, params TestControl[] Children)
{
    public nint Handle { get; init; }
}
