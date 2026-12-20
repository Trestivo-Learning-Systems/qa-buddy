static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Windows confirmation or identity check failed");
}

foreach (var identifier in new[] { "securityPin", "PinDialog", "pin_entry", "pincode", "customerPIN", "txtPINEntry", "cardCvv2", "CVC" })
    Check(IdentityCheck.SensitiveIdentifier.IsMatch(identifier));
foreach (var identifier in new[] { "shippingAddress", "Ping", "Pinboard", "PING", "PINBOARD", "pingStatus", "SpinBox", "pinwheel" })
    Check(!IdentityCheck.SensitiveIdentifier.IsMatch(identifier));

foreach (var id in new[] { "Recovery Code", "Verification\tCodePanel", "One\u00a0Time Code", "One\u2011time code", "One\u058atime code", "One\u2e40time code", "Panel PIN", "secretPanel" })
    Check(IdentityCheck.DiscoveryRoot(id) is (true, null));
Check(IdentityCheck.DiscoveryRoot(null) is (false, null));
Check(IdentityCheck.DiscoveryRoot("Shipping Panel") is (false, null));
Check(IdentityCheck.DiscoveryRoot("ShippingPanel") is (false, ["ShippingPanel"]));

// Evaluate the original toolbar ID before constructing an anonymous hint.
Check(IdentityCheck.NavigationName("Parcel lookup (F4)"));
Check(IdentityCheck.NavigationName("Archive (F11)"));
Check(!IdentityCheck.NavigationName("Unrelated caption"));
Check(!IdentityCheck.NavigationName(new string('x', 120) + " F4"));
var lateTooltip = Enumerable.Repeat<string?>(null, 64).Append("Invoice search (F6)");
var toolbarHints = IdentityCheck.NavigationHints(lateTooltip, help => ("", help, null, null), out var overflow);
Check(!overflow && toolbarHints.SequenceEqual(new[] { "Invoice search (F6)" }));
// A complete one-button window has no inventory or toolbar reason to inspect.
var smallWindow = new[] { (Chrome: false, Type: "Button", HelpText: "Freight query (F6)") };
Check(IdentityCheck.AdvertisesKey("F6", "", "F6", "Alternate lookup"));
Check(IdentityCheck.AdvertisesKey("F4", "Toolbar", null, "Other screen (f4)"));
Check(!IdentityCheck.AdvertisesKey("F1", "F12", "F10", null));
var smallMetadata = smallWindow.Any(c => IdentityCheck.NeedsNavigationMetadata(c.Chrome, c.Type))
    ? smallWindow.Select(c => IdentityCheck.NavigationText(c.HelpText, () => Check(false))).ToArray()
    : Array.Empty<string?>();
Check(smallMetadata is ["Freight query (F6)"]);
Check(IdentityCheck.NeedsNavigationMetadata(false, "Custom"));
Check(!IdentityCheck.NeedsNavigationMetadata(false, "Edit"));
foreach (var type in new[] { "MenuItem", "TabItem", "TreeItem", "Hyperlink" })
{
    Check(IdentityCheck.NeedsNavigationMetadata(false, type));
    Check(IdentityCheck.NavigationAction(type));
    Check(IdentityCheck.HintSource(true, type) && IdentityCheck.HintSource(false, type));
    var menuHints = IdentityCheck.NavigationHints(new[] { "Shipment lookup (F7)" },
        help => ("★", help, null, null), out overflow);
    Check(!overflow && menuHints is ["Shipment lookup (F7)"]);
}
var ordinaryButtons = Enumerable.Range(1, 513).Select(i =>
    (Indexed: i <= 512, Id: "tool" + i, Help: i == 513 ? "Freight lookup (F6)" : null));
var overflowHints = IdentityCheck.NavigationHints(ordinaryButtons.Where(c =>
    IdentityCheck.HintSource(false, "Button") &&
    IdentityCheck.HintCandidate(c.Indexed, false, false, c.Id, () => Check(false))),
    c => ("", c.Help, null, null), out overflow);
Check(!overflow && overflowHints.Single().Help == "Freight lookup (F6)");
Check(!IdentityCheck.HintSource(false, "Text"));

var disabledToolbar = Enumerable.Range(1, 205).Select(i =>
    (Enabled: false, Id: "slot" + i, Help: i == 205 ? "Parcel search (F4)" : null));
var disabledHints = IdentityCheck.NavigationHints(
    disabledToolbar.Where(c => IdentityCheck.HintCandidate(c.Enabled && c.Id.Length > 0, false, false, c.Id, () => Check(false))),
    c => ("", c.Help, null, null), out overflow);
Check(!overflow && disabledHints.Length == 1 && disabledHints[0].Help == "Parcel search (F4)");
Check(!IdentityCheck.HintCandidate(false, true, false, "slot", () => Check(false)));
foreach (var indexed in new[] { false, true })
{
    var withheld = false;
    var protectedItems = new[] { (Id: "password", Help: "Freight query (F6)") };
    var safeHints = IdentityCheck.NavigationHints(protectedItems.Where(c =>
        IdentityCheck.HintCandidate(indexed, false, false, c.Id, () => withheld = true)),
        c => ("", c.Help, null, null), out overflow);
    Check(withheld && !overflow && safeHints.Length == 0);
}

var keyedItem = IdentityCheck.HintIdentity("F6", "FreightLookup", () => Check(false));
var keyedHints = IdentityCheck.NavigationHints(new[] { keyedItem },
    c => (c.Name, null, null, null), out overflow);
Check(!overflow && keyedHints.Single() == ("F6", "FreightLookup"));

var omittedMetadata = false;
Check(IdentityCheck.HintCandidate(false, false, false, "disabledSlot", () => Check(false)));
Check(IdentityCheck.NavigationText("Parcel lookup (F4)", () => omittedMetadata = true) != null && !omittedMetadata);
Check(IdentityCheck.NavigationText(new string('x', 121) + " Archive lookup (F4)", () => omittedMetadata = true) == null);
Check(omittedMetadata);

var extraEdit = ("Freight lookup", "FreightQuery", true, (bool?)false);
Check(IdentityCheck.ExtraEdits(new[] { extraEdit }) is [{ AutomationId: "FreightQuery", Enabled: true }]);
Check(IdentityCheck.ExtraEdits(Enumerable.Repeat(extraEdit, 256))?.Length == 256);
Check(IdentityCheck.ExtraEdits(Enumerable.Repeat(extraEdit, 257)) == null);
Check(IdentityCheck.ExtraEdits(new[] { extraEdit, ("", "Password", true, (bool?)false) }) == null);

static string? FindDestination(params string[] visible) =>
    IdentityCheck.DestinationEdit(visible, "ParcelPanel", "ParcelQuery", id => id, id => id == "ParcelQuery");
Check(FindDestination("ParcelPanel", "ParcelQuery") == "ParcelQuery");
Check(FindDestination("ParcelPanel") == null);
Check(FindDestination("OtherPanel", "ParcelQuery") == null);
Check(FindDestination("ParcelPanel", "ParcelPanel", "ParcelQuery") == null);
Check(FindDestination("ParcelPanel", "ParcelQuery", "ParcelQuery") == null);
Check(IdentityCheck.NavigationHints(Enumerable.Range(1, 65), _ => ("", null, null, "F4"), out overflow).Length == 64 && overflow);
var toolbarBindings = new Dictionary<string, string>();
IdentityCheck.AddBinding(toolbarBindings, "F6", "@id:tool3", true, false, true);
Check(toolbarBindings["F6"] == "@id:tool3");
IdentityCheck.AddBinding(toolbarBindings, "F6", "@id:tool4", true, false, true);
Check(toolbarBindings["F6"] == "");
IdentityCheck.AddBinding(toolbarBindings, "F7", "@id:tool5", false, false, true);
Check(toolbarBindings["F7"] == "");
IdentityCheck.AddBinding(toolbarBindings, "F8", "@id:tool6", true, false, false);
IdentityCheck.AddBinding(toolbarBindings, "F8", "@id:tool7", true, false, true);
Check(toolbarBindings["F8"] == "");

Check(IdentityCheck.SensitiveId("recoveryCodeTool"));
Check(IdentityCheck.SensitiveId("verification CodeTool"));
Check(!IdentityCheck.SensitiveId("directoryTool"));
Check(IdentityCheck.SensitiveLookup(false, "DirectoryQuery", "Recovery code"));
Check(IdentityCheck.SensitiveLookup(null, "DirectoryQuery", "Directory"));
Check(!IdentityCheck.SensitiveLookup(false, "DirectoryQuery", "Directory"));

Check(IdentityCheck.OrdinaryControlClass("WindowsForms10.STATIC.app.0.abc_r8_ad1"));
Check(IdentityCheck.OrdinaryControlClass("Edit"));
Check(IdentityCheck.LookupEvidence(false, "PartsQuery", "Stock search", true) is (false, "Stock search"));
Check(IdentityCheck.LookupEvidence(false, "PartsQuery", "", true) is (false, ""));
Check(IdentityCheck.LookupEvidence(false, "PartsQuery", "Recovery code", true) is (true, null));
Check(IdentityCheck.LookupEvidence(false, "PartsQuery", new string('x', 181), true) is (false, null));
Check(IdentityCheck.LookupEvidence(false, "PartsPanel", "Parts", false) is (false, null));
foreach (var name in new[] { "#32770", "WindowsForms10.Window.8.app.0.abc", "Dialog", "Custom.STATIC", "" })
    Check(!IdentityCheck.OrdinaryControlClass(name));

// Handleless provider elements must pass the same preflight as native controls.
{
    var inventory = new ExitInventory();
    const string marker = "Reader";
    Check(!inventory.Verified);
    inventory.Observe("Text", false, 22, marker, marker);
    Check(inventory.Verified && inventory.Contains(22) && !inventory.Contains(23));
    ExitInventory Workspace(int button = 24, string caption = "Browse")
    {
        var scan = new ExitInventory([new("Heading", "Text", "Catalog"), new("BrowseAction", "Button", "Browse")]);
        scan.Observe("Text", false, 23, "Catalog", marker, "Heading");
        scan.Observe("Text", false, 22, marker, marker);
        Check(!scan.Verified);
        scan.Observe("Button", false, button, caption, marker, "BrowseAction");
        return scan;
    }
    Check(IdentityCheck.NativeGroup("WindowsForms10.BUTTON.app.0.abc", 0x50000007));
    Check(!IdentityCheck.NativeGroup("WindowsForms10.Window.8.app.0.abc", 0x50000007));
    Check(!IdentityCheck.NativeGroup("BUTTON", 0x50000000));
    foreach (var native in new[] { false, true })
    {
        var nested = new ExitInventory([new("Section", "Group", "Overview"), new("Heading", "Text", "Catalog")]);
        nested.Observe("Group", false, 25, "Overview", marker, "Section", native);
        nested.Observe("Text", false, 22, marker, marker);
        Check(!nested.Verified);
        nested.Observe("Text", false, 23, "Catalog", marker, "Heading");
        Check(nested.Verified == native);
        nested.Observe("Edit", false, 26, "Draft", marker, "DraftField");
        Check(!nested.Verified);
    }
    var workspace = Workspace();
    // A fixed accessible name can mask a warning without a name event.
    foreach (var (handle, reviewed) in new[] { (22, marker), (23, "Catalog"), (24, "Browse") })
    {
        var silent = new SignInChildren();
        silent.Observe(handle, "Pending changes");
        Check(!silent.ReviewedBy(workspace));
        silent.Observe(handle, reviewed);
        Check(!silent.ReviewedBy(workspace));
        Check(workspace.MatchesCaption(handle, reviewed));
        Check(!workspace.MatchesCaption(handle, "Pending changes"));
    }
    var stable = new SignInChildren();
    stable.Observe(22, marker);
    stable.Observe(23, "Catalog");
    stable.Observe(24, "Browse");
    Check(stable.ReviewedBy(workspace));
    stable.Observe(22, "Pending changes");
    Check(!stable.ReviewedBy(workspace));
    var masked = new SignInChildren();
    masked.Observe(22, "Signing in");
    masked.Observe(22, "Pending changes");
    Check(!masked.ReviewedBy(workspace));
    var shown = new SignInChildren();
    shown.Observe(23);
    shown.Observe(22, "Signing in");
    shown.Observe(24);
    shown.ObserveName(22, -4, 0);
    Check(shown.ReviewedBy(workspace) && workspace.SameAs(Workspace()));
    Check(!workspace.SameAs(Workspace(25)) && !Workspace(22).Verified);
    Check(!Workspace(24, "Discard").Verified);
    shown.Observe(25);
    Check(!shown.ReviewedBy(workspace));
    workspace.Observe("Text", false, 0, "Pending changes", marker, "Notice");
    Check(!workspace.Verified);

    var children = new SignInChildren();
    Check(children.ReviewedBy(inventory));
    children.Observe(22);
    children.Observe(22);
    Check(children.ReviewedBy(inventory));
    children.Observe(23);
    children.Observe(22);
    Check(!children.ReviewedBy(inventory));
    foreach (var initial in new string?[] { null, "", "Pending edits", "Signing in?", marker })
    {
        var warning = new SignInChildren();
        warning.Observe(22, initial);
        warning.Observe(22, "Signing in");
        warning.ObserveName(22, -4, 0);
        Check(!warning.ReviewedBy(inventory));
    }
    var late = new SignInChildren();
    late.ObserveName(22, -4, 0);
    late.Observe(22, "Signing in");
    Check(!late.ReviewedBy(inventory));
    var transition = new SignInChildren();
    transition.Observe(22, "Signing in");
    transition.ObserveName(22, -4, 0);
    Check(transition.ReviewedBy(inventory));
    transition.ObserveName(22, -4, 0);
    transition.Observe(22);
    Check(!transition.ReviewedBy(inventory));
    foreach (var (target, obj, childId) in new[] { (0, 0, 0), (23, 0, 0), (22, -4, 1), (22, 1, 0) })
    {
        var unmappedName = new SignInChildren();
        unmappedName.Observe(22, "Signing in");
        unmappedName.ObserveName(target, obj, childId);
        Check(!unmappedName.ReviewedBy(inventory));
    }
    var transient = new SignInChildren();
    transient.Observe(23);
    Check(!transient.ReviewedBy(inventory));
    transient.Observe(22);
    Check(!transient.ReviewedBy(inventory));
    foreach (var handle in new IntPtr[] { 0, 21, 22 })
    foreach (var (role, password, name) in new[] {
        ("Text", false, "Unsaved changes"), ("Text", false, "Ready"),
        ("Image", false, ""), ("Image", false, marker), ("Edit", true, ""),
        ("Button", false, "Discard"), ("Text", true, marker), ("Text", false, marker)
    })
    foreach (var first in new[] { true, false })
    {
        var scan = new ExitInventory();
        if (first) scan.Observe("Text", false, 22, marker, marker);
        scan.Observe(role, password, handle, name, marker);
        if (!first) scan.Observe("Text", false, 22, marker, marker);
        Check(!scan.Verified && !scan.Contains(handle) && !scan.Contains(22));
    }
}

// Desktop events must remain attributable at startup and throughout close.
// A broker thread can outlive its transient dialog.
{
    const int client = 42;
    const uint thread = 7;
    var windows = new Dictionary<IntPtr, (uint, int)> { [1] = (thread, 90), [2] = (9, client) };
    var members = new HashSet<int> { client };
    IdentityCheck.EventSource Source(Func<IntPtr, IntPtr> owner, bool clientHook = false) =>
        IdentityCheck.AttributeEvent(1, client, thread, clientHook, h => windows.GetValueOrDefault(h), owner, members.Contains);
    bool Unrelated(Func<IntPtr, IntPtr> owner) => Source(owner) == IdentityCheck.EventSource.Unrelated;
    Check(Source(_ => 0, true) == IdentityCheck.EventSource.Unknown);
    windows[1] = (thread, client);
    Check(Source(_ => 0, true) == IdentityCheck.EventSource.Client);
    Check(Source(_ => 0) == IdentityCheck.EventSource.Client);
    windows[1] = (thread, 90);
    Check(Unrelated(_ => 0));
    members.Add(90);
    Check(!Unrelated(_ => 0)); // An unowned sign-in helper in the job.
    members.Remove(90);
    windows[3] = (11, 91);
    members.Add(91);
    Check(!Unrelated(h => h == 1 ? 3 : 0)); // External broker owned by a helper.
    members.Remove(91);
    windows.Remove(3);
    Check(Unrelated(_ => 0));
    Check(!Unrelated(_ => 2)); // Broker owned by client.
    Check(!Unrelated(_ => 3)); // Missing owner.
    Check(!Unrelated(_ => 1)); // Cycle.
    Check(!Unrelated(h => { windows.Remove(h); return 0; })); // Destroyed during lookup.
    // Both hooks are armed, but only the desktop hook saw the broker.
    Check(Source(_ => 0) == IdentityCheck.EventSource.Unknown);
    Check(Source(_ => 0, true) == IdentityCheck.EventSource.Unknown);
    windows[1] = (thread + 1, 90);
    Check(!Unrelated(_ => 0)); // Reused handle.

    // A broker may disappear after returning its owner, or its owner
    // may disappear before the chain can be verified.
    windows[1] = (thread, 90);
    Check(!Unrelated(h => { windows.Remove(h); return 2; }));
    windows[1] = (thread, 90);
    windows[3] = (11, 91);
    Check(!Unrelated(h => {
        if (h == 1) return 3;
        windows.Remove(h);
        return 0;
    }));
    Check(!Unrelated(h => { windows[h] = (thread, 91); return 0; }));
}

// A marker can make a protected window ready for inspection without proving identity.
foreach (var type in new[] { "Text", "StatusBar" })
{
    Check(IdentityCheck.CanShowMarker(type, "Reader"));
    Check(!IdentityCheck.CanShowMarker(type, "  "));
    Check(IdentityCheck.Evidence([(type, "Reader")], "Operator", null) == "missing");
}
Check(!IdentityCheck.CanShowMarker("Edit", "Reader"));

// Expansion can fail after the provider has already opened the popup.
{
    bool open = false;
    int inspections = 0, closes = 0;
    int Attempt(bool fail) => DropdownOwnership.WhileExpanded(() =>
    {
        Check(!open);
        open = true;
        if (fail) throw new TimeoutException();
    }, () =>
    {
        Check(open);
        inspections++;
        return 2;
    }, () =>
    {
        Check(open);
        open = false;
        closes++;
    });
    try { Attempt(true); Check(false); }
    catch (TimeoutException) { }
    Check(!open && inspections == 0 && closes == 1);
    Check(Attempt(false) == 2 && !open && inspections == 1 && closes == 2);
}

// Two same-process dropdowns with identical rows and selection. Only the
// native popup handle distinguishes their selection callbacks.
{
    var controls = new Dictionary<IntPtr, string[]> {
        [101] = ["Oak", "Elm"], [202] = ["Oak", "Elm"]
    };
    var selected = new Dictionary<IntPtr, int> { [101] = 0, [202] = 0 };
    IntPtr native = 101;
    var safe = new DropdownItemState(42, true, false, false, true);
    var item = safe;
    var ownership = new DropdownOwnership(() => native, 42);
    IntPtr container = 101;
    int dispatches = 0;
    string popupId = "Trees";
    var managed = controls[101].ToArray();
    Action? afterInspection = null;
    Action? duringStateRead = null;
    bool SelectElm(IntPtr list) => ownership.TrySelect(list, popupId, 1, "Elm",
        () => managed.ToArray(), () => item, () =>
        {
            afterInspection?.Invoke();
            afterInspection = null;
            return container;
        }, (2, 0), () =>
        {
            duringStateRead?.Invoke();
            return (controls[101].Length, selected[101]);
        }, () =>
    {
        dispatches++;
        selected[container] = Array.IndexOf(controls[container], "Elm");
    });

    Check(!ownership.Matches(0, popupId) && !ownership.Matches(202, popupId));
    Check(!SelectElm(202));
    Check(ownership.Matches(101, popupId));
    Check(!SelectElm(202)); // Provider changed after enumeration.
    native = 202;
    Check(!SelectElm(101)); // Native popup changed before dispatch.
    Check(!SelectElm(202)); // Both changed together.
    Check(selected[101] == 0 && selected[202] == 0);
    native = 101;
    foreach (var changed in new[] {
        safe with { Enabled = false }, safe with { Password = true }, safe with { ProcessId = 43 },
        safe with { Sensitive = true }, safe with { ListItem = false }
    })
    {
        item = safe;
        Check(ownership.Matches(101, popupId) && item.IsSafe(42));
        item = changed;
        Check(!SelectElm(101) && selected[101] == 0);
    }
    item = safe;
    // The list and row still pass inspection, but the pattern now targets
    // the other dropdown, or no longer reports a selection container.
    container = 202;
    Check(ownership.Matches(101, popupId) && !SelectElm(101));
    container = 0;
    Check(!SelectElm(101));
    Check(dispatches == 0 && selected[101] == 0 && selected[202] == 0);
    container = 101;
    // Only the popup becomes sensitive. The control and both rows remain safe.
    popupId = "RecoveryCodeList";
    Check(!ownership.Matches(101, popupId) && !SelectElm(101));
    popupId = "Trees";
    Check(ownership.Matches(101, popupId));
    // Append after inspecting the original two rows. A cached enumeration
    // still looks unique and the native state has not changed.
    afterInspection = () => managed = [.. managed, "Elm"];
    Check(!SelectElm(101) && managed.Length == 3 && dispatches == 0 && selected[101] == 0);
    managed = ["Oak", "Elm", "Ash"];
    Check(!SelectElm(101)); // Even a nonmatching extra row invalidates the count.
    managed = controls[101].ToArray();
    afterInspection = () => selected[101] = 1;
    Check(!SelectElm(101) && dispatches == 0);
    selected[101] = 0;
    afterInspection = () => controls[101] = [.. controls[101], "Ash"];
    Check(!SelectElm(101) && dispatches == 0);
    controls[101] = ["Oak", "Elm"];
    // The native labels and the chosen managed row remain unchanged.
    managed[0] = "Elm";
    Check(controls[101][0] == "Oak" && !SelectElm(101));
    managed[0] = "Oak";
    managed = ["Oak", "Elm", "Elm"];
    Check(!SelectElm(101)); // A duplicate after the match must also block dispatch.
    managed = controls[101].ToArray();
    managed[1] = "Elmwood";
    Check(!SelectElm(101));
    Check(dispatches == 0 && selected[101] == 0 && selected[202] == 0);
    managed[1] = "Elm";
    // Only the native handle changes during the last count/selection read.
    duringStateRead = () => native = 202;
    Check(!SelectElm(101) && native == 202 && dispatches == 0);
    Check(selected[101] == 0 && selected[202] == 0);
    duringStateRead = null;
    native = 101;
    Check(ownership.Matches(101, popupId) && SelectElm(101));
    Check(dispatches == 1 && selected[101] == 1 && selected[202] == 0);
    Check(!ownership.Matches(202, popupId) && ownership.Matches(101, popupId));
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
// Only the first button appears in the visible inventory. A hidden sibling,
// including one with another role, still participates in checkpoint lookup.
var discoveryIds = new ControlIdentity.DiscoveryIds();
discoveryIds.Observe(eligible.Id, true);
discoveryIds.Observe("Unrelated", true);
Check(discoveryIds.Verified("Action"));
var hiddenDuplicate = eligible with { Role = "Edit" };
discoveryIds.Observe(hiddenDuplicate.Id, true);
Check(!discoveryIds.Verified("Action") && Resolve(eligible, hiddenDuplicate) == null);
Check(discoveryIds.Verified("Unrelated"));
foreach (var branch in new[] { ledger, other with { Role = "TitleBar" } })
{
    var inventory = new ControlIdentity.DiscoveryIds();
    inventory.Observe(eligible.Id, true);
    inventory.Excluded(branch, 2, node => node.Children, node => (node.Id, node.Role, node.Password));
    Check(!inventory.Verified("Action") && Resolve(eligible, branch) == null);
}
foreach (var (role, level) in new[] { ("TitleBar", 0), ("MenuBar", 1), ("Button", 1), ("MenuItem", 2) })
{
    Check(ControlIdentity.StandardChromeStructure(role, level, null, false));
    Check(!ControlIdentity.StandardChromeStructure(role, level, true, false));
    Check(!ControlIdentity.StandardChromeStructure(role, level, null, true));
    Check(ControlIdentity.StandardChromeStructure(role, level, null, null));
    Check(!ControlIdentity.StandardChromeStructure(role, level + 1, null, false));
}
Check(!ControlIdentity.StandardChromeStructure("Edit", 1, null, false));
Check(!ControlIdentity.StandardChromeStructure("Custom", 1, null, false));
Check(ControlIdentity.CanCompareShortcut("@id:Catalog", true));
Check(!ControlIdentity.CanCompareShortcut("Catalog", true));
Check(!ControlIdentity.CanCompareShortcut("@id:", true));
Check(ControlIdentity.CanCompareShortcut("Catalog", false));
Check(ControlIdentity.AwaitingOwnedTransition(false, 0, true, true, true, true));
Check(!ControlIdentity.AwaitingOwnedTransition(true, 0, true, true, true, true));
Check(!ControlIdentity.AwaitingOwnedTransition(false, 1, true, true, true, true));
Check(!ControlIdentity.AwaitingOwnedTransition(false, 0, false, true, true, true));
Check(!ControlIdentity.AwaitingOwnedTransition(false, 0, true, false, true, true));
Check(!ControlIdentity.AwaitingOwnedTransition(false, 0, true, true, false, true));
Check(!ControlIdentity.AwaitingOwnedTransition(false, 0, true, true, true, false));
const string destinationName = "Card lookup";
int chromeReads = 0;
string DuplicateName() { chromeReads++; return destinationName; }
foreach (bool? sensitivity in new bool?[] { null, true })
{
    var excludedName = ControlIdentity.ExcludedName(sensitivity, DuplicateName);
    Check(excludedName == null && chromeReads == 0);
}
Check(ControlIdentity.ExcludedName(false, DuplicateName) == destinationName && chromeReads == 1);
Check(ControlIdentity.ExcludedName(false, () => "") == "");
var inaccessibleIds = new ControlIdentity.DiscoveryIds();
inaccessibleIds.Observe("BeforeChrome", true);
bool chromeComplete = ControlIdentity.TryScanExcluded(inaccessibleIds, () =>
    throw new InvalidOperationException("Synthetic child enumeration failure"));
inaccessibleIds.Observe("AfterChrome", true);
Check(!chromeComplete && !inaccessibleIds.Verified("BeforeChrome") && !inaccessibleIds.Verified("AfterChrome"));
Check(!ControlIdentity.TryScanExcluded(null, () => throw new InvalidOperationException()));
Check(ControlIdentity.TryScanExcluded(null, () => { }));
var mixedIds = new ControlIdentity.DiscoveryIds();
mixedIds.Observe("Before", true);
mixedIds.SkipPassword();
mixedIds.Observe("After", true);
Check(!mixedIds.Verified("Before") && !mixedIds.Verified("After"));
var incompleteIds = new ControlIdentity.DiscoveryIds();
incompleteIds.Observe(eligible.Id, true);
incompleteIds.Excluded(ledger, 41, node => node.Children, node => (node.Id, node.Role, node.Password));
Check(!incompleteIds.Verified("Action"));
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

// A child menu caption cannot override contradictory parent evidence.
const string menuCaption = "F4 Search depot";
Check(IdentityCheck.MenuEvidenceMatches(menuCaption, "", "Search depot (F4)", null, "F4"));
Check(!IdentityCheck.MenuEvidenceMatches(menuCaption, "", "Search shipment (F4)", null, null));
Check(!IdentityCheck.MenuEvidenceMatches(menuCaption, "", null, "Search shipment", null));
Check(!IdentityCheck.MenuEvidenceMatches(menuCaption, "", null, null, "F5"));

sealed record TestControl(string? Id, string? Role, bool? Password, params TestControl[] Children)
{
    public nint Handle { get; init; }
}
