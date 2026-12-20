using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using FlaUI.Core;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Definitions;
using FlaUI.UIA3;
using FlaUI.UIA2;
using Candidate = OwnedDesktop.Candidate;

if (args is ["--guard-exit", var digest, var token, var parent])
{
    try
    {
        if (digest.Length != 64 || !digest.All(Uri.IsHexDigit) ||
            !Guid.TryParseExact(token, "N", out _) || !int.TryParse(parent, out var pid))
            throw new ArgumentException();
        OwnedDesktop.GuardExit(digest, token, pid);
    }
    catch { Environment.ExitCode = 1; }
    return;
}

// Only this writer owns stdout. Neither library diagnostics nor client logs are replies.
Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
var protocol = Console.Out;
Console.SetOut(TextWriter.Null);
using var agent = new DesktopAgent();
var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
string? line;
while ((line = Console.ReadLine()) is not null)
{
    if (string.IsNullOrWhiteSpace(line)) continue;
    Response response;
    Command? command = null;
    try
    {
        command = JsonSerializer.Deserialize<Command>(line, options) ?? throw new Refusal("JSON command required.");
        response = await agent.Handle(command);
    }
    catch (Exception error)
    {
        response = agent.Failure(command?.Op, error);
    }
    protocol.WriteLine(JsonSerializer.Serialize(response with
    {
        RequestId = command?.RequestId, Op = command?.Op, Backend = agent.Backend,
        Candidates = response.Candidates > 0 ? response.Candidates : agent.Count,
        ElapsedMs = agent.Elapsed, Cleanup = agent.Cleanup
    }, options));
    protocol.Flush();
}

sealed partial class DesktopAgent : IDisposable
{
    private AutomationBase? automation;
    private UIA3Automation? chromeProvider;
    private OwnedDesktop? instance;
    private OwnedDesktop App => instance ?? throw new Refusal("Launch an allowed application first.");
    private readonly Stopwatch clock = new();
    private Candidate? pin, stable, chosen;
    private Candidate[] offered = [], selectedGroup = [], windowOffer = [];
    private Candidate? verifiedOwner;
    // Never return a field value or its hash. Only the receipt of a matching task fill leaves the agent.
    private readonly Dictionary<(Candidate Window, string Selector), (string Digest, string? DateDigest, string Receipt)> fills = new();
    private bool sandboxMenus, blankForms, followedSearch;
    private readonly HashSet<string> exploredKeys = [];
    private string? expandedMenu;
    private string[] priorItems = [];
    private Candidate? menuRoot;
    private (Candidate Root, Candidate Child, Candidate? Via)? identityPath;
    private string? shortcutExpected;
    private bool inspectingShortcut;
    private sealed record ShortcutProof(Candidate Window, IntPtr Focus, string Name, string Id, ControlType Type,
        Candidate Source, IntPtr OriginalFocus, ShortcutEvidence Evidence, bool Inspected = false);
    private ShortcutProof? shortcutProof;
    private bool ownerConfirmed;
    private long offerUntil;
    private int choiceSequence, choiceBase;
    private string appIdentity = "", stage = "", shape = "";
    private long since;
    private bool opening, partial, depthLimit, foreignTree, skippedWindow, unreadableSubtree, opaqueRegion;
    private bool IncompleteShortcutScan => depthLimit || foreignTree || skippedWindow || unreadableSubtree;
    public string Backend { get; private set; } = "uia3";
    public int Count => instance?.Count ?? lastCount;
    private int lastCount;
    public long Elapsed => clock.ElapsedMilliseconds;
    public string Cleanup { get; private set; } = "none";

    public async Task<Response> Handle(Command command)
    {
        // Video samples can interleave with both pinned reads and window selection.
        // They still require CheckPin and never count as a confirming read.
        // An off-inventory paired read can occur between the two pinned
        // inspections. Lookup is read-only and cannot consume a confirmation.
        bool pairedRead = command.Op == "lookup" && shortcutProof is { Inspected: true } &&
            shortcutExpected != null && command.Expected == shortcutExpected;
        if (command.Op is not ("inspect" or "screenshot") && !pairedRead)
        {
            shortcutProof = null;
            inspectingShortcut = false;
            // A paused session can still request an explicit read-only window check.
            if (command.Op is not ("snapshot" or "windows" or "selectWindow")) shortcutExpected = null;
        }

        // Distinct operations make older agents refuse scoped requests.
        bool scoped = command.Op is "scope.click" or "scope.fill" or "scope.exactName"
            or "scope.exactButtonText" or "scope.exactTabSelection";
        if (scoped)
        {
            if (command.Name == null || command.Name.Length > 250 ||
                !Regex.IsMatch(command.Name, @"\A@scope:[a-zA-Z0-9_.-]{1,80}(/[a-zA-Z0-9_.-]{1,80}){1,8}\z") ||
                IdentityCheck.SensitiveIdentifier.IsMatch(command.Name))
                throw new Refusal("Expected a mapped window path and control AutomationId.");
            // A click may open or close a dialog. Report the verified target at dispatch.
            var owner = CheckPin();
            var count = Count;
            var result = await Dispatch(command with { Op = command.Op![6..] }, true);
            return result with { Candidates = count, Selected = count > 1, WindowToken = owner.Cookie.ToString() };
        }
        return await Dispatch(command, false);
    }

    private async Task<Response> Dispatch(Command command, bool scoped)
    {
        switch (command.Op)
        {
            case "readiness":
                RequireAllowedExecutable(command.Path);
                OwnedDesktop.CheckDesktop();
                return new(true);
            case "launchExit":
            case "launch":
                if (instance != null) throw new Refusal("Close the current app first.");
                var fullPath = RequireAllowedExecutable(command.Path);
                clock.Restart();
                shortcutExpected = null;
                shortcutProof = null;
                Backend = command.Backend == "uia2" ? "uia2" : "uia3";
                if (command.Backend is not (null or "uia2" or "uia3")) throw new Refusal("Choose uia3 or uia2.");
                automation?.Dispose();
                automation = Backend == "uia2" ? new UIA2Automation() : new UIA3Automation();
                sandboxMenus = string.Equals(Environment.GetEnvironmentVariable("QA_BUDDY_SANDBOX_MENUS"),
                    fullPath, StringComparison.OrdinalIgnoreCase);
                blankForms = sandboxMenus && string.Equals(Environment.GetEnvironmentVariable("QA_BUDDY_SANDBOX_BLANK_FORMS"),
                    fullPath, StringComparison.OrdinalIgnoreCase);
                followedSearch = false;
                exploredKeys.Clear();
                priorItems = [];
                expandedMenu = null;
                menuRoot = null;
                appIdentity = Hash(Environment.MachineName, fullPath.ToUpperInvariant(),
                    FileVersionInfo.GetVersionInfo(fullPath).FileVersion, Backend);
                instance = new OwnedDesktop(fullPath, command.Op == "launchExit");
                opening = true;
                Cleanup = "active";
                stage = "waiting for an owned foreground window";
                if (command.Poll) return new(true, Pending: true);
                for (;;)
                {
                    await Task.Delay(150);
                    var result = Discover(null, exitOnly: command.Op == "launchExit");
                    if (!result.Pending) return result;
                    if (offered.Length > 0)
                        throw new Refusal("Multiple eligible windows. Use supervised discovery to choose the active window.");
                }
            case "discover": return Discover(command.Choice);
            case "windows": return Windows();
            case "selectWindow": return SelectWindow(command.Choice);
            case "identity": return Identity(command);
            case "requestExit":
            {
                var budget = Stopwatch.StartNew();
                App.BeginExitPreflight();
                if (command.TimeoutMs is < 1000 or > 30000)
                    throw new Refusal("Require a reviewed exit timeout of 1–30 seconds.");
                if (!command.Pinned || command.Name == null ||
                    !Regex.IsMatch(command.Name, @"\A[a-zA-Z0-9_.-]{1,80}\z") ||
                    IdentityCheck.SensitiveIdentifier.IsMatch(command.Name))
                    throw new Refusal("Map a non-sensitive root AutomationId.");
                var exitWindow = CheckPin();
                ExitInventory? baseline = null;
                ExitInventory VerifyExitIdentity()
                {
                    var inventory = new ExitInventory(command.ExitControls);
                    var evidence = Identity(command, inventory);
                    if (evidence.Matched != true || evidence.Partial || identityPath != null ||
                        CheckPin() != exitWindow || !ownerConfirmed || verifiedOwner != exitWindow ||
                        command.Expected != exitWindow.Cookie.ToString() ||
                        Resolve(exitWindow).Properties.AutomationId.ValueOrDefault != command.Name)
                        throw new Refusal("Signed-in root window could not be verified.");
                    if (!inventory.Verified || (baseline != null && !inventory.SameAs(baseline)))
                        throw new Refusal("Unexpected window content. Inspect the launched session.");
                    return inventory;
                }
                baseline = VerifyExitIdentity();
                void InspectContent()
                {
                    var root = Resolve(exitWindow);
                    var inventory = new ExitInventory(command.ExitControls);
                    partial = false;
                    _ = Visible(root, exit: inventory, marker: command.Marker!.Trim()).ToArray();
                    if (partial || !inventory.SameAs(baseline) || root.Properties.AutomationId.ValueOrDefault != command.Name)
                        throw new Refusal("Unexpected window content. Inspect the launched session.");
                }
                App.RequestExit(exitWindow, budget, command.TimeoutMs, VerifyExitIdentity, InspectContent);
                pin = null;
                return new(true, Matched: true, WindowToken: command.Expected);
            }
            case "observeExit":
                return new(true, Matched: App.ObserveExit(command.Expected), WindowToken: command.Expected);
            case "snapshot": return Snapshot(false);
            case "inspect": return Snapshot(true);
            case "navigate":
                if (string.IsNullOrEmpty(command.Expected) || string.IsNullOrEmpty(command.Name))
                    throw new Refusal("Refresh navigation choices.");
                return Read(CheckPin(), true, command);
            case "lookup": return Lookup(command.Name, command.Expected);
            case "state.select-item":
            case "state.set-check":
            case "state.set-radio":
                return SetFormsState(command);
            case "exactButtonText":
            case "exactTabSelection":
                return FormsCheckpoint(command, scoped);
            case "exactName":
                if (!scoped && command.Name?.StartsWith("@id:", StringComparison.Ordinal) != true || string.IsNullOrWhiteSpace(command.Value))
                    throw new Refusal("Expected an AutomationId and visible name.");
                var equal = scoped
                    ? ControlIdentity.ExactName(ScopedTarget(Resolve(CheckPin()), command.Name!).Name, command.Value)
                    : Unique(command.Name).Name == command.Value;
                CheckPin();
                return new(true, Matched: equal);
            case "contains":
                if (string.IsNullOrWhiteSpace(command.Name)) throw new Refusal("Expected visible text.");
                var match = Visible(Resolve(CheckPin())).Any(c => c.Name.Contains(command.Name, StringComparison.Ordinal));
                CheckPin();
                return new(true, Matched: match);
            case "ownedShortcut":
            case "exploreShortcut":
            case "shortcut":
            case "submit": return await Transition(command);
            case "taskClick": return Activate(TaskTarget(command, "button"));
            case "click": return Activate(scoped ? ScopedTarget(Resolve(CheckPin()), command.Name!) : FindNamed(command.Name));
            case "taskFill":
            case "activate-fill":
            case "fill":
                if (command.Value == null) throw new Refusal("Fill requires a value.");
                var field = command.Op == "taskFill" ? TaskTarget(command, "input") :
                    scoped ? ScopedTarget(Resolve(CheckPin()), command.Name!) : FindNamed(command.Name);
                if (!field.Patterns.Value.IsSupported || field.Properties.IsPassword.ValueOrDefault)
                    throw new Refusal("No safe value operation is available.");
                if (command.Op == "activate-fill")
                {
                    var handle = field.Properties.NativeWindowHandle.ValueOrDefault;
                    if (field.ControlType != ControlType.Edit || field.Patterns.Value.Pattern.IsReadOnly)
                        throw new Refusal("Activate-fill requires a writable edit.");
                    App.ActivateEdit(CheckPin(), handle, selectedGroup);
                    field = FindNamed(command.Name);
                    if (field.Properties.NativeWindowHandle.ValueOrDefault != handle || field.ControlType != ControlType.Edit ||
                        field.Properties.IsPassword.ValueOrDefault || !field.Patterns.Value.IsSupported)
                        throw new Refusal("Edit changed before filling. Inspect the result.");
                }
                var value = field.Patterns.Value.Pattern;
                var target = CheckPin();
                bool upper = command.Op == "activate-fill" &&
                    App.UppercaseEdit(target, field.Properties.NativeWindowHandle.ValueOrDefault);
                var requested = upper ? command.Value.ToUpperInvariant() : command.Value;
                value.SetValue(requested);
                if (command.Op == "taskFill")
                {
                    var date = DateReceipt.Canonical(requested, System.Globalization.CultureInfo.CurrentCulture, false);
                    fills[(target, command.Name!)] = (Hash(requested), date == null ? null : Hash(date), command.Marker!);
                }
                if (command.Op == "activate-fill")
                {
                    var actual = value.Value;
                    CheckPin();
                    if (actual != requested)
                        throw new Refusal("Edit did not retain the requested value. Inspect before retrying.");
                }
                return new(true);
            case "screenshot":
                App.Print(CheckPin(), RequireAllowedScreenshot(command.Path));
                return new(true);
            case "point": return Point(command.X, command.Y);
            case "close":
                Close();
                return new(true);
            default: throw new Refusal("Unsupported op. Use launch, snapshot, click, fill, screenshot, point, or close.");
        }
    }

    // Commands run serially. Only these fixed stage names may enter diagnostics.
    private enum FormsStage { Input, Owner, Tree, Target, Handle, Selection, ButtonNative, TabNative, Recheck, Pin }
    private FormsStage formsStage;
    private string? missingTabProperty;

    // Only fixed property labels may cross the protocol boundary.
    private T TabProperty<T>(string property, Func<T> read)
    {
        try { return read(); }
        catch (FlaUI.Core.Exceptions.PropertyNotSupportedException)
        {
            missingTabProperty = property;
            throw;
        }
    }

    public Response Failure(string? op, Exception error)
    {
        var reason = error is Refusal ? error.Message : "Windows automation failed. Check the interactive session and refresh.";
        if (op is "exactButtonText" or "exactTabSelection" or "scope.exactButtonText" or "scope.exactTabSelection")
        {
            if (error is FlaUI.Core.Exceptions.PropertyNotSupportedException)
                reason = formsStage == FormsStage.Selection && missingTabProperty != null
                    ? $"{Backend} cannot verify tab property {missingTabProperty}." +
                        (Backend == "uia2" ? " Start a new Windows session with UIA3." : "")
                    : "A required automation property is unavailable.";
            else if (error is FlaUI.Core.Exceptions.ElementNotAvailableException ||
                error.HResult == unchecked((int)0x80040201)) // UIA_E_ELEMENTNOTAVAILABLE
                reason = "The control is no longer available. Take a fresh snapshot.";
            reason += $" [forms.{formsStage}]";
        }
        if (error is not Refusal) pin = null;
        if (op is "navigate" or "screenshot" or "point" or "activate-fill" or "shortcut" or "ownedShortcut" or "exploreShortcut" or "submit" || error is UnknownActivation) pin = null;
        if (op is "launch" or "launchExit" or "discover")
            try { Close(); } catch { Cleanup = "unverified"; }
        ShortcutEvidence? evidence = op == "exploreShortcut" ? new("preflight", 0, 0, "unknown", "unknown") : null;
        if (op == "inspect" && shortcutProof is { } proof)
        {
            shortcutProof = null;
            // CheckPin can clear the pin before Snapshot samples the foreground.
            var failure = error switch
            {
                OwnerFailure => "ownership",
                WindowChanged or WindowSetChanged => "windows",
                _ => "scan"
            };
            evidence = proof.Evidence with { Reason = failure, Foreground = "unknown", Focus = "unknown" };
            try
            {
                var state = App.ShortcutFocus(proof.Source, proof.OriginalFocus);
                evidence = evidence with { Foreground = state.Foreground, Focus = state.Focus };
            }
            catch { /* The process or desktop may no longer be available. */ }
        }
        return new(false, Error: reason, FocusRequired: error is WindowChanged or WindowSetChanged,
            IdentityReason: (error as OwnerFailure)?.Reason ?? (error as Unconfirmed)?.Reason,
            DestinationStatus: (error as Unconfirmed)?.Status,
            ShortcutEvidence: evidence);
    }

    private Response Discover(int? choice, bool exitOnly = false)
    {
        if (!opening) throw new Refusal("No pending discovery.");
        if (Elapsed > (offered.Length > 0 || chosen != null ? 60000 : 12000))
            throw new Refusal("Startup timed out while " + stage + ".");
        var candidates = App.Candidates();
        if (choice != null)
        {
            if (!offered.SequenceEqual(candidates) || !offered.Any(c => c.Cookie.ToInt32() == choice))
                throw new Refusal("Window choices changed. Inspect again.");
            chosen = offered.Single(c => c.Cookie.ToInt32() == choice);
            selectedGroup = offered;
            offered = [];
        }
        if (candidates.Length > 1 && !selectedGroup.SequenceEqual(candidates))
        {
            if (candidates.Length > 12) throw new Refusal("Too many owned windows. Close extras and retry.");
            stable = chosen = null;
            offered = candidates;
            stage = "waiting for an explicit window choice";
            return new(true, Pending: true, Choices: candidates.Select(c =>
                new Choice(c.Cookie.ToInt32(), OwnedDesktop.Active(c))).ToArray());
        }
        offered = [];
        var active = candidates.FirstOrDefault(OwnedDesktop.Active);
        if (active == default || (chosen != null && active != chosen))
        {
            stage = "waiting for the approved window to have focus";
            stable = null;
            return new(true, Pending: true);
        }
        stage = exitOnly ? "waiting for visible sign-in content" :
            "waiting for usable controls beyond a toolbar or inaccessible region";
        Response view;
        try { view = Read(active); }
        catch (Exception error) when (error is not Refusal || error is WindowChanged)
        {
            stable = null;
            return new(true, Pending: true);
        }
        // A protected exit needs no clickable control. Identity is checked
        // separately against the pinned window after it stabilizes.
        if (!view.Controls!.Any(c =>
            (c.Role != "text" && c.Enabled && c.Selector != null && !c.Chrome) ||
            (exitOnly && IdentityCheck.CanShowMarker(c.ControlType, c.Name))))
        {
            stable = null;
            return new(true, Pending: true);
        }
        stage = "checking that controls are stable";
        if (active != stable || shape != view.WindowIdentity)
        {
            stable = active;
            shape = view.WindowIdentity!;
            since = Elapsed;
        }
        if (Elapsed - since < 450) return new(true, Pending: true);
        if (Elapsed > (chosen == null ? 12000 : 60000)) throw new Refusal("Startup timed out while " + stage + ".");
        App.Verify(active);
        pin = active;
        opening = false;
        return view;
    }

    private void ClearWindowSelection()
    {
        pin = chosen = null;
        selectedGroup = [];
        identityPath = null;
        // Keep the expected selector for read-only inspection, never the old proof.
        shortcutProof = null;
    }

    private Response Windows()
    {
        if (opening) throw new Refusal("Complete discovery first.");
        // Choosing a window is always explicit. Listing invalidates the old pin.
        ClearWindowSelection();
        windowOffer = [];
        var windows = App.Candidates();
        if (windows.Length is < 1 or > 12) throw new Refusal("Expected 1 to 12 eligible application windows.");
        windowOffer = windows;
        choiceBase = choiceSequence;
        choiceSequence = checked(choiceSequence + windows.Length);
        offerUntil = Elapsed + 60000;
        return new(true, Choices: windows.Select((c, i) =>
            new Choice(choiceBase + i + 1, OwnedDesktop.Active(c))).ToArray());
    }

    private Response SelectWindow(int? choice)
    {
        var offeredNow = windowOffer;
        windowOffer = [];
        ClearWindowSelection();
        int index = choice.GetValueOrDefault() - choiceBase - 1;
        if (opening || index < 0 || index >= offeredNow.Length || Elapsed >= offerUntil ||
            !offeredNow.SequenceEqual(App.Candidates()))
            throw new WindowSetChanged();
        var current = offeredNow[index];
        App.VerifyTarget(current, offeredNow);
        if (offeredNow.Length > 1)
        {
            chosen = current;
            selectedGroup = offeredNow;
        }
        pin = current;
        inspectingShortcut = shortcutExpected != null;
        return new(true, WindowToken: current.Cookie.ToString());
    }

    private void ValidateSet(Candidate[] windows, Candidate current)
    {
        if (selectedGroup.Length > 1)
        {
            if (!selectedGroup.SequenceEqual(windows) || chosen != current) throw new WindowSetChanged();
        }
        else if (windows.Length != 1 || windows[0] != current) throw new WindowSetChanged();
        App.Verify(current);
    }

    private Candidate CheckPin(OwnedDesktop.DropdownPin? dropdown = null)
    {
        try
        {
            if (pin is not Candidate current || opening) throw new Refusal("Take a fresh snapshot before continuing.");
            if (dropdown != null && dropdown.Form != current) throw new WindowChanged();
            ValidateSet(App.Candidates(dropdown), current);
            if (identityPath is { } path && path.Child == current &&
                App.VerifyOwner(path.Root, current, selectedGroup, dropdown) != path.Via)
                throw new OwnerFailure("ownerChanged");
            return current;
        }
        catch { pin = null; throw; }
    }

    private Response Identity(Command command, ExitInventory? exit = null)
    {
        if (string.IsNullOrWhiteSpace(command.Marker) || command.Marker.Length > 200)
            throw new Refusal("A local Windows profile marker is required.");
        Candidate? expected = command.Pinned ? CheckPin() : null;
        pin = null;
        var windows = App.Candidates();
        if (windows.Length > 1 && opening) throw new Refusal("Multiple eligible windows during sign-in.");
        if (windows.Length == 0) throw new WindowChanged();
        var current = chosen ?? windows[0];
        ValidateSet(windows, current);
        if (expected != null && expected != current) throw new WindowChanged();
        var window = Resolve(current);
        partial = false;
        var visible = Visible(window, exit: exit, marker: command.Marker.Trim()).ToArray();
        string Evidence(IEnumerable<Item> fields) =>
            IdentityCheck.Evidence(fields.Select(c => (c.Type.ToString(), c.Name)), command.Marker, command.Expired);
        identityPath = null;
        var reason = Evidence(visible);
        bool direct = reason == "matched";
        if (direct) App.IdentityVerified();
        if (reason == "missing" && !opening && ownerConfirmed &&
            verifiedOwner is Candidate owner && owner != current)
        {
            try
            {
                var via = App.VerifyOwner(owner, current, selectedGroup);
                var intermediate = via is Candidate link ? Evidence(Visible(ResolveOwned(link))) : "missing";
                var root = Evidence(Visible(ResolveOwned(owner)));
                if (App.VerifyOwner(owner, current, selectedGroup) != via)
                    throw new OwnerFailure("ownerChanged");
                reason = IdentityCheck.FromOwner(root, intermediate, via.HasValue);
                if (reason is "ownerMatched" or "chainMatched") identityPath = (owner, current, via);
            }
            catch (OwnerFailure failure) { reason = failure.Reason; }
        }
        bool matched = direct || reason is "ownerMatched" or "chainMatched";
        ValidateSet(App.Candidates(), current);
        if (direct)
        {
            ownerConfirmed = verifiedOwner == current;
            verifiedOwner = current;
        }
        if (!matched) { ownerConfirmed = false; verifiedOwner = null; }
        if (matched)
        {
            pin = current;
            opening = false;
        }
        return new(true, Matched: matched, WindowToken: current.Cookie.ToString(),
            Partial: partial, Truncated: visible.Length > 200, Selected: windows.Length > 1, IdentityReason: reason);
    }

    private Response Snapshot(bool pinned)
    {
        try
        {
            if (opening) throw new Refusal("Complete discovery first.");
            if (pinned)
            {
                var current = CheckPin();
                if (shortcutProof == null && !inspectingShortcut)
                {
                    var snapshot = Read(current, true);
                    if (CheckPin() != current) throw new WindowChanged();
                    return snapshot;
                }
                var before = App.ShortcutFocus(current, IntPtr.Zero);
                var inspected = Read(current, true);
                var after = App.ShortcutFocus(current, IntPtr.Zero);
                var focus = inspected.ShortcutFocus == "menu" || before.Focus == "menu" || after.Focus == "menu" ? "menu" :
                    before.Foreground != "source" || after.Foreground != "source" ||
                    before.Target == IntPtr.Zero || before.Target != after.Target ? "unknown" :
                    shortcutProof is { } proof && proof.Window == current && proof.Focus == after.Target
                        ? "stable" : "changed";
                inspected = inspected with { ShortcutFocus = focus };
                if (CheckPin() != current) throw new WindowChanged();
                if (shortcutProof is { } pending)
                    shortcutProof = pending.Inspected ? null : pending with { Inspected = true };
                return inspected;
            }
            pin = null;
            var candidates = App.Candidates();
            if ((candidates.Length > 1 || selectedGroup.Length > 1) && !selectedGroup.SequenceEqual(candidates))
                throw new WindowSetChanged();
            var active = candidates.FirstOrDefault(OwnedDesktop.Active);
            if (active == default || (candidates.Length > 1 && active != chosen))
                throw new WindowChanged();
            pin = active;
            var view = Read(CheckPin());
            if (CheckPin() != active) throw new WindowChanged();
            return view;
        }
        catch { pin = null; throw; }
    }

    private Window Resolve(Candidate candidate)
    {
        // An owned sign-in dialog can appear before the application has a main window.
        App.Verify(candidate);
        return ResolveOwned(candidate);
    }

    private Window ResolveOwned(Candidate candidate)
    {
        var window = automation!.FromHandle(candidate.Handle).AsWindow();
        if (window.Properties.ProcessId.ValueOrDefault != App.Pid)
            throw new Refusal("Window ownership changed. Take a fresh snapshot.");
        return window;
    }

    private static string Hash(params string?[] fields) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(fields)));

    // Some desktop menus expose a group pane and a child label, without Invoke
    // or AcceleratorKey. Bind only to a unique direct label under a named menu.
    private record MenuHint(Item Parent, string Key, string Label, bool Group);
    private static IEnumerable<MenuHint> MenuHints(Item[] tree)
    {
        foreach (var item in tree)
        {
            if (item.DataRegion || item.Type is not (ControlType.Pane or ControlType.Text) ||
                item.MenuParent is not Item parent || parent.Type != ControlType.Pane ||
                !Regex.IsMatch(parent.Id, @"^(group|item)[A-Z][A-Za-z0-9_]{1,70}$")) continue;
            var match = Regex.Match(item.Name, @"^(F(?:[1-9]|1[0-2]))\b[\s:–-]+([\p{L}][\p{L}0-9 &-]{0,70})$");
            if (match.Success)
                yield return new(parent, match.Groups[1].Value, match.Groups[2].Value,
                    parent.Id.StartsWith("group", StringComparison.Ordinal));
        }
    }

    private Response FollowOwned(Candidate root, Candidate? previous = null)
    {
        var until = Elapsed + 7000;
        while (Elapsed < until)
        {
            Thread.Sleep(200);
            var windows = App.Candidates();
            if (windows.Length == 1 && windows[0] == root) continue;
            if (previous != null && windows.Contains(previous.Value)) continue;
            if (windows.Length != 2 || !windows.Contains(root)) throw new WindowSetChanged();
            var child = windows.Single(c => c != root);
            if (!OwnedDesktop.Active(child)) continue;
            App.VerifyOwner(root, child, windows);
            Thread.Sleep(250);
            App.VerifyOwner(root, child, windows);
            chosen = pin = child;
            selectedGroup = windows;
            identityPath = (root, child, null);
            menuRoot = root;
            followedSearch = previous == null;
            return new(true, Selected: true, WindowToken: child.Cookie.ToString());
        }
        throw new UnknownActivation();
    }

    private AutomationElement TaskTarget(Command command, string role)
    {
        var current = CheckPin();
        var view = Read(current);
        var control = view.Controls!.SingleOrDefault(c => c.Selector == command.Name);
        if (view.TaskStamp != command.Expected || control == null || !control.Enabled || control.Role != role ||
            view.Truncated || (view.Partial && (!control.DirectTarget || view.CoverageReasons is not ["opaqueRegion"])) ||
            (role == "input" && !Guid.TryParseExact(command.Marker, "D", out _)))
            throw new Refusal("Task control changed. Refresh and review the form.");
        var item = Unique(command.Name);
        if (Role(item.Type) != role || item.Id != control.AutomationId || item.Name != control.Name ||
            !item.Element.Properties.IsEnabled.ValueOrDefault || (view.Partial && (item.Opaque || item.Chrome)))
            throw new Refusal("Task target changed before input.");
        CheckPin();
        return item.Element;
    }

    private static IEnumerable<string> FunctionKeys(Item item) =>
        new[] { item.Element.Properties.AcceleratorKey.ValueOrDefault, item.Element.Properties.AccessKey.ValueOrDefault }
            .Select(value => value?.Trim().ToUpperInvariant() ?? "")
            .Where(value => Regex.IsMatch(value, @"\AF(?:[1-9]|1[0-2])\z")).Distinct();

    private static Control NavigationMetadata(Item item, Control control, Action omitted)
    {
        bool menu = control.ControlType == "MenuShortcut";
        Control Veto()
        {
            omitted();
            return control with { Sensitive = true, Selector = null };
        }
        if (item.Password != false || item.DataRegion || IdentityCheck.SensitiveId(item.Id))
            return menu ? Veto() : control;
        if (!menu && control.ControlType is not ("CustomInvoke" or "NavigationHint") &&
            !IdentityCheck.NavigationAction(control.ControlType)) return control;
        bool incomplete = false;
        void Missing() { incomplete = true; omitted(); }
        string? ReadLabel(Func<string?> read)
        {
            try { return IdentityCheck.NavigationText(read(), Missing); }
            catch (Exception) { return null; }
        }
        var help = ReadLabel(() => item.Element.Properties.HelpText.ValueOrDefault);
        var description = ReadLabel(() => item.Element.Patterns.LegacyIAccessible.Pattern.Description.ValueOrDefault);
        var keys = FunctionKeys(item).ToArray();
        // A menu activation must retain exactly the same destination evidence
        // during proposal and dispatch.
        if (menu && (keys.Length > 1 || !IdentityCheck.MenuEvidenceMatches(control.Name,
            item.Name, help, description, keys.FirstOrDefault()))) return Veto();
        if (incomplete) return control with { Sensitive = true, Selector = null };
        return control with { HelpText = help, Description = description == help ? null : description,
            ShortcutHint = keys.Length == 1 ? keys[0] : null };
    }

    private Response Read(Candidate candidate, bool inspect = false, Command? navigation = null)
    {
        var window = Resolve(candidate);
        partial = depthLimit = foreignTree = skippedWindow = unreadableSubtree = opaqueRegion = false;
        var discoveryIds = new ControlIdentity.DiscoveryIds();
        var menus = new MenuScan();
        var visible = Visible(window, discoveryIds: discoveryIds, menus: inspect ? menus : null).ToArray();
        var popup = menus.Popup;
        var names = visible.GroupBy(c => c.Name).ToDictionary(g => g.Key, g => g.Count());
        var ids = visible.GroupBy(c => c.Id).ToDictionary(g => g.Key, g => g.Count());
        Control Describe(Item c)
        {
            var uniqueId = c.Id.Length > 0 && ids[c.Id] == 1;
            var uniqueName = c.Name.Length > 0 && names[c.Name] == 1 &&
                !c.Name.StartsWith("@id:", StringComparison.Ordinal) &&
                !ControlIdentity.IsScopedSelector(c.Name);
            var selector = uniqueId ? "@id:" + c.Id : uniqueName ? c.Name : null;
            string? receipt = null;
            if (c.Type == ControlType.Edit && selector != null && fills.TryGetValue((candidate, selector), out var prior))
            {
                try
                {
                    if (!c.Element.Properties.IsPassword.ValueOrDefault && c.Element.Patterns.Value.IsSupported)
                    {
                        var actual = c.Element.Patterns.Value.Pattern.Value.Value;
                        if (Hash(actual) == prior.Digest ||
                            (prior.DateDigest != null &&
                             DateReceipt.Canonical(actual, System.Globalization.CultureInfo.CurrentCulture, true) is string date &&
                             Hash(date) == prior.DateDigest))
                            receipt = prior.Receipt;
                    }
                }
                catch (Exception) { /* Unreadable fields cannot confirm retention. */ }
            }
            return new Control(c.Name, Role(c.Type), c.Id, c.Type.ToString(),
                c.Element.Properties.IsEnabled.ValueOrDefault, selector, c.Chrome, c.Depth,
                uniqueId && !c.Opaque && !c.Chrome, receipt, c.Password,
                !partial && uniqueId && discoveryIds.Verified(c.Id),
                inspect && !popup && !menus.IdsOnly && !IncompleteShortcutScan && SafeShortcutMarker(c) && names[c.Name] == 1 && !menus.Chrome.Any(x => x.Name == c.Name),
                inspect && !popup && !IncompleteShortcutScan && SafeShortcutMarker(c) && uniqueId && !menus.Chrome.Any(x => x.Id == c.Id),
                c.Expanded, c.MenuBarItem, c.Collapsed);
        }
        var described = visible.Select(item => (Item: item, Control: Describe(item))).ToArray();
        var controls = described.Select(t => t.Control).OrderBy(c => c.Role == "text").Take(200).ToArray();
        // WinForms and WPF append process-specific hashes to registered class names.
        var cls = Regex.Replace(window.Properties.ClassName.ValueOrDefault ?? "", @"(\.app\.0\..*|;[0-9a-fA-F-]{36}\]$)", "");
        var rootId = window.Properties.AutomationId.ValueOrDefault;
        var root = IdentityCheck.DiscoveryRoot(rootId);
        var identity = Hash(appIdentity, cls, rootId,
            JsonSerializer.Serialize(controls.Select(c => new { c.ControlType, c.AutomationId, c.Depth, c.Enabled })));
        var truncated = visible.Length > controls.Length;
        var reasons = new List<string>();
        var editsComplete = !depthLimit && !foreignTree && !skippedWindow &&
            described.Count(t => t.Item.Type == ControlType.Edit) == controls.Count(c => c.ControlType == "Edit");
        EditHint[]? extraEdits = null;
        if (inspect && !editsComplete && !depthLimit && !foreignTree && !skippedWindow)
        {
            var inventory = controls.ToHashSet(ReferenceEqualityComparer.Instance);
            extraEdits = IdentityCheck.ExtraEdits(described
                .Where(t => t.Item.Type == ControlType.Edit && !inventory.Contains(t.Control))
                .Select(t => (t.Item.Name, t.Item.Id, t.Control.Enabled, t.Item.Password)));
        }
        if (truncated) reasons.Add("inventoryLimit");
        if (opaqueRegion) reasons.Add("opaqueRegion");
        if (depthLimit) reasons.Add("depthLimit");
        if (foreignTree) reasons.Add("foreignTree");
        if (skippedWindow) reasons.Add("skippedWindow");

        // Keep the ordinary inventory bounded. Index navigation separately across
        // the entire pinned window, counting duplicates even in opaque regions.
        Control[]? choices = null;
        Control[]? navigationHints = null;
        string? stamp = null;
        var excluded = new Dictionary<string, int>();
        void Skip(string reason) => excluded[reason] = excluded.GetValueOrDefault(reason) + 1;
        var bindings = new Dictionary<string, string>();
        string? shortcutStamp = null;
        bool hintOverflow = false;
        bool omittedMetadata = false;
        void Omitted() => omittedMetadata = true;
        if (inspect && !depthLimit && !foreignTree)
        {
            // A key advertised by two elements, or by a disabled element,
            // cannot authorize dispatch. Only indexed custom actions qualify.
            void CollectBindings(HashSet<AutomationElement>? invokable)
            {
                foreach (var (item, control) in described)
                    foreach (var key in FunctionKeys(item))
                        IdentityCheck.AddBinding(bindings, key, control.Selector, control.Enabled,
                            !item.DataRegion && !item.Opaque && control.Role == "button",
                            item.Password == false && invokable?.Contains(item.Element) == true);
            }
            // The operator must have verified that the ellipsis command in the
            // sandbox search window opens an empty editor without creating data.
            bool formScope = blankForms && followedSearch && menuRoot != null && identityPath?.Child == candidate &&
                Regex.IsMatch(window.Name ?? "", @"\b(Search|Lookup|Find)\b", RegexOptions.IgnoreCase);
            bool menuScope = sandboxMenus && menuRoot == null && selectedGroup.Length == 0;
            if (partial || truncated || formScope || menuScope ||
                described.Any(t => IdentityCheck.NeedsNavigationMetadata(t.Item.Chrome, t.Control.ControlType)))
            {
                var eligible = new List<(Item Item, Control Control)>();
                foreach (var (item, control) in described)
                {
                    if (formScope && item.Type == ControlType.Button && !item.DataRegion && control.Enabled &&
                        Regex.IsMatch(item.Name, @"^&?(Add|New)(\.\.\.|…)$", RegexOptions.IgnoreCase) &&
                        Regex.IsMatch(item.Id, @"^((btn|button)(Add|New)|[0-9]{1,18})$", RegexOptions.IgnoreCase) &&
                        names[item.Name] == 1 && ids[item.Id] == 1 && item.Element.Patterns.Invoke.IsSupported)
                    {
                        eligible.Add((item, control with { ControlType = "BlankFormLauncher", Role = "button", Selector = item.Name }));
                        continue;
                    }
                    var custom = item.Type == ControlType.Custom || item.Opaque;
                    if (item.DataRegion) { Skip("dataRegion"); continue; }
                    if (item.Type is not (ControlType.MenuItem or ControlType.TabItem or ControlType.TreeItem or
                        ControlType.Hyperlink or ControlType.Button or ControlType.Custom)) { Skip("nonAction"); continue; }
                    if (!control.Enabled) { Skip("disabled"); continue; }
                    if (item.Name.Length == 0 && item.Id.Length == 0) { Skip("unnamed"); continue; }
                    if (control.Selector == null || (custom && (item.Id.Length == 0 || ids[item.Id] != 1 ||
                        (item.Name.Length > 0 && names[item.Name] != 1)))) { Skip("ambiguous"); continue; }
                    if (control.Selector.Length > 180 || item.Name.Length > 180 || item.Id.Length > 180)
                    { Skip("oversize"); continue; }
                    if (custom && !item.Element.Patterns.Invoke.IsSupported) { Skip("noInvoke"); continue; }
                    eligible.Add((item, custom ? control with { Role = "button", ControlType = "CustomInvoke" } : control));
                }
                CollectBindings(new HashSet<AutomationElement>(
                    eligible.Where(t => t.Control.ControlType == "CustomInvoke").Select(t => t.Item.Element),
                    ReferenceEqualityComparer.Instance));
                var hints = new List<MenuHint>();
                IntPtr menuFocus = IntPtr.Zero;
                if (eligible.Count(t => t.Control.ControlType == "BlankFormLauncher") > 1)
                    eligible.RemoveAll(t => t.Control.ControlType == "BlankFormLauncher");
                if (menuScope)
                {
                    try { menuFocus = App.NavigationFocus(candidate); }
                    catch (Refusal) { Skip("focusUnavailable"); }
                    if (menuFocus != IntPtr.Zero) hints.AddRange(MenuHints(visible).Distinct());
                }
                foreach (var hint in hints)
                {
                    var parent = hint.Parent;
                    if (ids[parent.Id] != 1 || bindings.ContainsKey(hint.Key) || exploredKeys.Contains(hint.Key) ||
                        !parent.Element.Properties.IsEnabled.ValueOrDefault ||
                        hints.Count(h => h.Parent == parent) != 1) continue;
                    var peers = hints.Where(h => h.Key == hint.Key && !priorItems.Contains(h.Parent.Id)).ToArray();
                    if (peers.Length != 1 || peers[0] != hint) continue;
                    if (expandedMenu != null && !hints.Any(h => h.Group && h.Parent.Id == expandedMenu)) continue;
                    if (expandedMenu == null ? !hint.Group :
                        hint.Group || !Regex.IsMatch(hint.Label, @"^(Search|Find|Browse)\b", RegexOptions.IgnoreCase)) continue;
                    eligible.Add((parent, new Control(hint.Key + " " + hint.Label, "button", parent.Id,
                        "MenuShortcut", true, "@id:" + parent.Id, true, parent.Depth)));
                }
                var targets = eligible.OrderByDescending(t => t.Item.Chrome)
                    .ThenBy(t => t.Item.Type == ControlType.Button).Take(513).ToArray();
                if (eligible.Count > 512) excluded["indexLimit"] = eligible.Count - 512;
                if (targets.Length > 512) reasons.Add("navigationLimit");
                choices = targets.Take(512).Select(t => NavigationMetadata(t.Item, t.Control, Omitted)).ToArray();
                var actionable = targets.Take(512).Select(t => t.Item.Element).ToHashSet(ReferenceEqualityComparer.Instance);
                var metadata = described.Where(t => IdentityCheck.HintSource(t.Item.Chrome, t.Control.ControlType) &&
                        IdentityCheck.HintCandidate(actionable.Contains(t.Item.Element), t.Item.DataRegion,
                            t.Item.Password, t.Item.Id, Omitted))
                    .OrderByDescending(t => IdentityCheck.NavigationName(t.Item.Name))
                    .Select(t =>
                    {
                        var hint = IdentityCheck.HintIdentity(t.Item.Name, t.Item.Id, Omitted);
                        return NavigationMetadata(t.Item, new Control(hint.Name, "text", hint.Id,
                            "NavigationHint", t.Control.Enabled, null, t.Item.Chrome, t.Item.Depth), Omitted);
                    });
                navigationHints = IdentityCheck.NavigationHints(metadata, c =>
                    (c.Name, c.HelpText, c.Description, c.ShortcutHint), out hintOverflow);
                // A competing hint can exist only in a toolbar item's ID or help text.
                // Remove ambiguous bindings from both the offer and fresh dispatch.
                for (int i = 0; i < choices.Length; i++)
                {
                    var menu = choices[i];
                    if (menu.ControlType != "MenuShortcut") continue;
                    string key = menu.Name.Split(' ')[0];
                    if (hintOverflow || omittedMetadata || targets.Length > 512 ||
                        choices.Concat(navigationHints).Any(other => other != menu &&
                            IdentityCheck.AdvertisesKey(key, other.Name, other.AutomationId, other.HelpText, other.Description, other.ShortcutHint)))
                        choices[i] = menu with { Selector = null, Sensitive = true };
                }
                stamp = Hash(candidate.Cookie.ToString(), identity, editsComplete.ToString(), JsonSerializer.Serialize(controls),
                    JsonSerializer.Serialize(navigationHints), JsonSerializer.Serialize(extraEdits),
                    JsonSerializer.Serialize(choices), JsonSerializer.Serialize(reasons), menuFocus.ToString(),
                    JsonSerializer.Serialize(hints.Select(h => new { h.Key, h.Label, h.Parent.Id })));
                if (navigation != null && navigation.Expected == stamp)
                {
                    var index = Array.FindIndex(choices, c => c.Selector == navigation.Name);
                    if (index >= 0)
                    {
                        var selected = targets[index];
                        var element = selected.Item.Element;
                        // Re-read the exact UIA element immediately before activation.
                        if (element.Properties.ProcessId.ValueOrDefault != App.Pid ||
                            element.Properties.IsPassword.ValueOrDefault || element.Properties.IsOffscreen.ValueOrDefault ||
                            !element.Properties.IsEnabled.ValueOrDefault || element.BoundingRectangle.IsEmpty ||
                            (element.Name?.Trim() ?? "") != selected.Item.Name ||
                            (element.Properties.AutomationId.ValueOrDefault?.Trim() ?? "") != selected.Control.AutomationId ||
                            element.ControlType != selected.Item.Type ||
                            ((selected.Control.ControlType is "CustomInvoke" or "BlankFormLauncher") && !element.Patterns.Invoke.IsSupported))
                            throw new Refusal("Navigation control changed. No action sent.");
                        CheckPin();
                        if (selected.Control.ControlType == "BlankFormLauncher" && formScope)
                        {
                            followedSearch = false;
                            Activate(element, settle: false);
                            return FollowOwned(menuRoot!.Value, candidate);
                        }
                        if (selected.Control.ControlType == "MenuShortcut")
                        {
                            var verified = NavigationMetadata(selected.Item, selected.Control, Omitted);
                            if (verified.Selector == null || verified != choices[index])
                                throw new Refusal("Menu evidence changed. No action sent.");
                            var hint = hints.Single(h => h.Parent == selected.Item);
                            App.Shortcut(candidate, int.Parse(hint.Key[1..]), selectedGroup, menuFocus);
                            priorItems = hints.Select(h => h.Parent.Id).ToArray();
                            expandedMenu = hint.Parent.Id;
                            if (!hint.Group) return FollowOwned(candidate);
                            Thread.Sleep(500);
                            return new(true);
                        }
                        return Activate(element);
                    }
                }
            }
            else CollectBindings(null);
            if (!popup && !IncompleteShortcutScan && !hintOverflow && !omittedMetadata)
            {
                try
                {
                    var focus = App.NavigationFocus(candidate);
                    shortcutStamp = Hash(candidate.Cookie.ToString(), identity, stamp, focus.ToString(),
                        JsonSerializer.Serialize(bindings), JsonSerializer.Serialize(controls));
                }
                catch (Refusal) { Skip("focusUnavailable"); }
            }
        }
        if (inspect && shortcutStamp == null)
        {
            foreach (var entry in menus.Blockers) excluded[entry.Key] = entry.Value;
            if (popup) Skip("activeMenu");
            if (hintOverflow) Skip("tooManyHints");
            if (omittedMetadata) Skip("omittedHint");
            if (unreadableSubtree) Skip("incompleteTree");
        }
        if (navigation != null) throw new Refusal("Navigation target changed. Refresh the window.");
        App.Verify(candidate);
        // Report only the requested selector, never extra inventory or focus handles.
        string? shortcutMatch = null;
        bool checkShortcut = inspect && (shortcutProof != null || inspectingShortcut);
        if (checkShortcut && !popup && shortcutExpected is string expected && !IncompleteShortcutScan &&
            ControlIdentity.CanCompareShortcut(expected, menus.IdsOnly))
        {
            var matches = visible.Concat(menus.Chrome).Where(c => MatchesKey(c, expected)).Take(2).ToArray();
            if (matches is [var item] && SafeShortcutMarker(item) &&
                (shortcutProof is not { } proof || proof.Window != candidate ||
                 (item.Name, item.Id, item.Type) == (proof.Name, proof.Id, proof.Type)))
                shortcutMatch = expected;
        }
        return new(true, ShortcutMatch: shortcutMatch,
            ShortcutFocus: checkShortcut && popup ? "menu" : null, Navigation: choices, NavigationStamp: stamp, CoverageReasons: reasons.ToArray(),
            NavigationExcluded: excluded, ShortcutStamp: shortcutStamp, Bindings: bindings, NavigationHints: navigationHints,
            EditsComplete: editsComplete, ExtraEdits: extraEdits, VerifiesDestinationInput: inspect && shortcutStamp != null,
            Text: string.Join("\n", controls.Select(c => c.Name)), Controls: controls,
            Truncated: truncated, Partial: partial, WindowIdentity: identity,
            // Visible skips child windows. Only the pinned root owns these controls.
            SensitiveRoot: root.Sensitive,
            WindowPath: root.Path,
            // Task validation uses an ordinary read without shortcut-only metadata.
            TaskStamp: Hash(candidate.Cookie.ToString(), identity, JsonSerializer.Serialize(controls.Select(c => c with {
                UniqueShortcutName = false, UniqueShortcutId = false, Expanded = false, Collapsed = false, MenuBarItem = false
            })),
                JsonSerializer.Serialize(reasons), truncated.ToString(), partial.ToString()),
            WindowToken: candidate.Cookie.ToString());
    }

    // Popup evidence belongs to the traversal, including nodes omitted from the inventory.
    private sealed class MenuScan
    {
        public bool SavedShortcut;
        public bool IdsOnly;
        // Bounded provider diagnostics only. Never include a caption, handle,
        // automation ID or exception text in a refusal.
        public readonly Dictionary<string, int> Blockers = new();
        public void Block(string reason) => Blockers[reason] = Blockers.GetValueOrDefault(reason) + 1;
        public bool Popup;
        // Title-bar controls can veto uniqueness but are never destinations.
        public readonly List<Item> Chrome = new();
    }

    private (bool Named, bool Expanded, bool Collapsed, bool BarItem, bool Popup) MenuState(
        MenuScan? scan, AutomationElement e, ControlType type, string? rawId, bool popupMenu, bool namedAncestor, bool parentIsMenuBar)
    {
        var namedMenu = rawId?.Trim().EndsWith("Menu", StringComparison.Ordinal) == true;
        // Ordinary lookups only need the naming convention for sandbox hints.
        if (scan == null) return (namedMenu, false, false, false, false);
        // A popup can expose its destination label as a sibling. A permanent
        // menu bar alone is not evidence of an open popup.
        // A custom tree may host an inline command popup without exposing a
        // *Menu AutomationId. Its expansion state is still affirmative menu
        // evidence, including when the tree appears after the inventory cap.
        var launcher = namedMenu || type is ControlType.MenuItem or ControlType.SplitButton or
            ControlType.ComboBox or ControlType.Button or ControlType.Custom or
            ControlType.Pane or ControlType.Group or ControlType.ToolBar or ControlType.List or ControlType.Tree;
        ExpandCollapseState? state = null;
        try
        {
            if (launcher && e.Patterns.ExpandCollapse.IsSupported)
                state = e.Patterns.ExpandCollapse.Pattern.ExpandCollapseState.Value;
        }
        catch (Exception)
        {
            // Keep the inventory usable without treating an unreadable launcher as closed.
            scan.Block("unreadableExpansion" + type);
            unreadableSubtree = true;
        }
        var expanded = state is ExpandCollapseState.Expanded or ExpandCollapseState.PartiallyExpanded;
        // Only an explicit collapse distinguishes a closed Custom launcher
        // from a same-named container with no expansion pattern.
        var collapsed = type == ControlType.Custom && state == ExpandCollapseState.Collapsed;
        // A leaf outside a permanent bar can be the only popup evidence.
        var barItem = parentIsMenuBar && type == ControlType.MenuItem;
        // A closed launcher can also have a *Menu ID. Require a container
        // or a nested pane as used by MenuHints, even with hints disabled.
        var customMenu = namedMenu && !collapsed && type is (ControlType.Pane or ControlType.Group or ControlType.Custom or
            ControlType.ToolBar or ControlType.List or ControlType.Tree);
        var popup = popupMenu || expanded || customMenu || (namedAncestor && type == ControlType.Pane) ||
            type == ControlType.Menu ||
            (type == ControlType.MenuItem && !barItem);
        return (namedMenu, expanded, collapsed, barItem, popup);
    }

    // Managed UIA2 omits IsPassword on native title bars and their system
    // buttons. Only use UIA3 for this excluded chrome on the very same HWND.
    // Never read an unclassified UIA2 name or infer that missing means false.
    private AutomationElement? VerifiedTitleBar(AutomationElement root, AutomationElement bar, MenuScan scan)
    {
        var handle = root.Properties.NativeWindowHandle.ValueOrDefault;
        if (handle == IntPtr.Zero || root.Properties.ProcessId.ValueOrDefault != App.Pid) return null;
        chromeProvider ??= new UIA3Automation();
        var other = chromeProvider.FromHandle(handle);
        if (other.Properties.NativeWindowHandle.ValueOrDefault != handle ||
            other.Properties.ProcessId.ValueOrDefault != App.Pid) return null;
        var bars = other.FindAllChildren().Where(c => c.Properties.ProcessId.ValueOrDefault == App.Pid &&
            c.ControlType == ControlType.TitleBar).ToArray();
        if (bars.Length != 1) { scan.Block("alternateTitleBarCount"); return null; }
        bool Same(AutomationElement a, AutomationElement b, int level)
        {
            if (a.Properties.ProcessId.ValueOrDefault != App.Pid || b.Properties.ProcessId.ValueOrDefault != App.Pid ||
                a.ControlType != b.ControlType || level > 3) return false;
            bool? Privacy(AutomationElement element) =>
                element.Properties.IsPassword.TryGetValue(out var privateField) ? privateField : null;
            if (!ControlIdentity.StandardChromeStructure(a.ControlType.ToString(), level, Privacy(a), Privacy(b)))
            {
                scan.Block("alternatePrivacy" + a.ControlType);
                return false;
            }
            if (a.Properties.AutomationId.ValueOrDefault != b.Properties.AutomationId.ValueOrDefault)
            {
                scan.Block("alternateId" + a.ControlType);
                return false;
            }
            if (a.BoundingRectangle != b.BoundingRectangle ||
                a.Properties.IsOffscreen.ValueOrDefault != b.Properties.IsOffscreen.ValueOrDefault)
            {
                scan.Block("alternateBounds" + a.ControlType);
                return false;
            }
            var left = a.FindAllChildren();
            var right = b.FindAllChildren();
            if (left.Length != right.Length || left.Length > 12)
            {
                scan.Block("alternateChildren" + a.ControlType);
                return false;
            }
            for (int i = 0; i < left.Length; i++)
                if (!Same(left[i], right[i], level + 1)) return false;
            return true;
        }
        return Same(bar, bars[0], 0) ? bars[0] : null;
    }

    private void ScanExcluded(AutomationElement element, ControlType type, int depth, bool onScreen,
        bool? password, string? rawId, MenuScan scan, ControlIdentity.DiscoveryIds? discoveryIds, bool inWindow,
        bool popupMenu = false, bool namedAncestor = false, bool parentIsMenuBar = false, bool structuralOnly = false)
    {
        var (namedMenu, expanded, collapsed, barItem, popup) =
            MenuState(scan, element, type, rawId, popupMenu, namedAncestor, parentIsMenuBar);
        var visible = onScreen && element.BoundingRectangle.Width > 0 && element.BoundingRectangle.Height > 0;
        if (expanded || (visible && popup)) scan.Popup = true;
        if (visible)
        {
            // A dormant dialog is harmless only while its subtree stays hidden.
            if (inWindow) { partial = skippedWindow = true; return; }
            // When both providers agree on standard title-bar geometry and
            // controls, ID-based shortcuts can count their IDs without ever
            // reading the chrome captions. Text-based shortcuts remain blocked.
            var name = structuralOnly ? "" : ControlIdentity.ExcludedName(password, () => element.Name);
            if (name == null)
            {
                scan.Block("unknownPrivacy" + type);
                unreadableSubtree = true;
            }
            else scan.Chrome.Add(new Item(element, name, rawId?.Trim() ?? "", type, true, depth, true, Excluded: true));
        }
        foreach (var child in element.FindAllChildren())
        {
            if (depth >= 40) { partial = depthLimit = true; discoveryIds?.SkipPassword(); return; }
            if (child.Properties.ProcessId.ValueOrDefault != App.Pid)
            {
                partial = foreignTree = true;
                discoveryIds?.SkipPassword();
                continue;
            }
            bool? secret = child.Properties.IsPassword.TryGetValue(out var value) ? value : null;
            if (secret == true)
            {
                scan.Block("protectedChrome");
                unreadableSubtree = true;
                discoveryIds?.SkipPassword();
                continue;
            }
            var id = child.Properties.AutomationId.ValueOrDefault;
            discoveryIds?.Observe(id, false);
            var childType = child.ControlType;
            ScanExcluded(child, childType, depth + 1, !child.Properties.IsOffscreen.ValueOrDefault,
                secret, id, scan, discoveryIds, inWindow || childType == ControlType.Window, popup,
                namedAncestor || (namedMenu && !collapsed && type != ControlType.MenuBar && !barItem),
                type == ControlType.MenuBar && visible, structuralOnly);
        }
    }

    private record Item(AutomationElement Element, string Name, string Id, ControlType Type, bool Chrome, int Depth, bool Opaque, bool DataRegion = false, Item? MenuParent = null, bool? Password = null, bool MenuRegion = false, bool Expanded = false, bool MenuBarItem = false, bool Collapsed = false, bool Excluded = false);
    private IEnumerable<Item> Visible(AutomationElement root, bool chrome = false, int depth = 1, bool opaque = false, bool dataRegion = false, bool inMenu = false, Item? menuParent = null,
        ControlIdentity.DiscoveryIds? discoveryIds = null, bool blocked = false, ExitInventory? exit = null, string marker = "", bool menuRegion = false, bool popupMenu = false, bool parentIsMenuBar = false, MenuScan? menus = null, bool namedAncestor = false)
    {
        if (depth > 40) { partial = depthLimit = true; yield break; }
        foreach (var e in root.FindAllChildren())
        {
            // Refuse foreign subtrees before reading names, IDs or values.
            if (e.Properties.ProcessId.ValueOrDefault != App.Pid) { partial = foreignTree = true; continue; }
            // A protected session must also reject virtual dialogs with no native handle.
            var type = e.ControlType;
            if (type == ControlType.Window && App.ProtectedExit)
            {
                partial = true;
                throw new Refusal("Unexpected window. Inspect the launched session.");
            }
            bool? password = e.Properties.IsPassword.TryGetValue(out var value) ? value : null;
            var onScreen = !e.Properties.IsOffscreen.ValueOrDefault;
            if (type == ControlType.Window && (menus == null || password == true) && onScreen &&
                e.BoundingRectangle.Width > 0 && e.BoundingRectangle.Height > 0)
                partial = skippedWindow = true;
            // Never read a password's name, ID or value. For protected exit,
            // an unclassified visible field cannot be treated as a known label.
            if (password == true || (exit != null && password == null && type != ControlType.TitleBar))
            {
                // A saved route may coexist with a separate password edit, which
                // cannot be a marker. Explore needs full evidence of absence.
                if (menus != null && (!menus.SavedShortcut || type != ControlType.Edit ||
                    inMenu || menuRegion || chrome))
                {
                    menus.Block("protectedSubtree");
                    unreadableSubtree = true;
                }
                discoveryIds?.SkipPassword();
                if (onScreen && exit != null)
                    exit.Observe(type.ToString(), true, IntPtr.Zero, null, marker);
                continue;
            }
            // Detect custom menu containers even when sandbox key hints are disabled.
            var readId = discoveryIds != null || sandboxMenus || menus != null;
            var rawId = readId ? e.Properties.AutomationId.ValueOrDefault : null;
            var inaccessible = blocked || ControlIdentity.Inaccessible(type.ToString(), password);
            discoveryIds?.Observe(rawId, !inaccessible);
            // Navigation trims IDs, but checkpoint lookup uses ordinal equality.
            if (rawId != null && rawId != rawId.Trim()) discoveryIds?.Observe(rawId.Trim(), false);
            if (type is ControlType.TitleBar or ControlType.Window)
            {
                if (menus != null)
                {
                    if (!ControlIdentity.TryScanExcluded(discoveryIds, () =>
                    {
                        bool structuralOnly = Backend == "uia2" && type == ControlType.TitleBar && depth == 1 &&
                            password == null && VerifiedTitleBar(root, e, menus) != null;
                        menus.IdsOnly |= structuralOnly;
                        ScanExcluded(e, type, depth, onScreen, password, rawId, menus, discoveryIds,
                            type == ControlType.Window, popupMenu, namedAncestor, parentIsMenuBar, structuralOnly);
                    }))
                    {
                        menus.Block("excludedScanFailed" + type);
                        unreadableSubtree = true;
                    }
                }
                else
                    discoveryIds?.Excluded(e, depth + 1, parent => parent.FindAllChildren(), child => DescribeTarget(child, skipPrivate: true));
                continue;
            }

            var name = onScreen && exit != null ? e.Name?.Trim() ?? "" : null;
            if (onScreen && exit != null)
            {
                var handle = e.Properties.NativeWindowHandle.ValueOrDefault;
                exit.Observe(type.ToString(), false, handle, name, marker, e.Properties.AutomationId.ValueOrDefault,
                    type == ControlType.Group && App.IsNativeGroup(handle));
            }
            var data = dataRegion || type is ControlType.DataGrid or ControlType.Document;
            // Both menu kinds disqualify destination markers, even through hidden
            // containers. Only sandbox menus supply keyboard navigation hints.
            var (namedMenu, expanded, collapsed, barItem, popup) =
                MenuState(menus, e, type, rawId, popupMenu, namedAncestor, parentIsMenuBar);
            // Expansion is affirmative evidence even for a virtual item with no
            // bounds or visible descendants. Ignore dormant hidden containers.
            if (menus != null && expanded) menus.Popup = true;
            var menu = menuRegion || popup || type is ControlType.MenuBar or ControlType.MenuItem;
            var uncertain = opaque || data || type == ControlType.Custom;
            var bar = chrome || type is ControlType.ToolBar or ControlType.MenuBar or ControlType.StatusBar;
            Item? current = null;
            if (onScreen && e.BoundingRectangle.Width > 0 && e.BoundingRectangle.Height > 0)
            {
                if (menus != null && popup) menus.Popup = true;
                if (uncertain) partial = opaqueRegion = true;
                var id = (readId ? rawId : e.Properties.AutomationId.ValueOrDefault)?.Trim() ?? "";
                current = new Item(e, name ?? e.Name?.Trim() ?? "", id, type, bar, depth, uncertain, data, menuParent, password, menu, expanded, barItem, collapsed);
                yield return current;
            }
            // Sandbox hints use any visible *Menu ancestor, including a permanent
            // MenuBar. This opt-in convention is independent of popup detection.
            var nested = inMenu || (sandboxMenus && current != null && namedMenu);
            // Hidden ancestors are omitted from the inventory. Keep the actual direct
            // parent so a label cannot attach to a previous visible sibling.
            foreach (var child in Visible(e, bar, depth + 1, uncertain, data, nested, inMenu ? current : null, discoveryIds, inaccessible, exit, marker, menu, popup, type == ControlType.MenuBar && current != null, menus,
                namedAncestor || (namedMenu && !collapsed && type != ControlType.MenuBar && !barItem)))
                yield return child;
        }
    }

    private Item[] Matches(string? name) => Matches(name, Resolve(CheckPin()));

    private Item[] Matches(string? name, Window window)
    {
        if (string.IsNullOrWhiteSpace(name)) throw new Refusal("A visible control name is required.");
        if (ControlIdentity.IsScopedSelector(name))
            throw new Refusal("Scoped paths require a scoped Windows operation.");
        var key = name.Trim();
        return Visible(window)
            .Where(c => MatchesKey(c, key))
            .Take(2).ToArray();
    }

    private (Item[] Matches, bool Popup) ShortcutScan(string? name, Window window, bool savedShortcut)
    {
        if (string.IsNullOrWhiteSpace(name) || ControlIdentity.IsScopedSelector(name))
            throw new Refusal("A visible shortcut destination is required.");
        var key = name.Trim();
        var menus = new MenuScan { SavedShortcut = savedShortcut };
        unreadableSubtree = false;
        var tree = Visible(window, menus: menus).ToArray();
        if (!ControlIdentity.CanCompareShortcut(key, menus.IdsOnly)) unreadableSubtree = true;
        return (tree.Concat(menus.Chrome).Where(c => MatchesKey(c, key)).Take(2).ToArray(), menus.Popup);
    }

    private static bool MatchesKey(Item item, string key) =>
        key.StartsWith("@id:", StringComparison.Ordinal)
            ? item.Id.Length > 0 && item.Id == key[4..] : item.Name == key;

    private static bool SafeShortcutMarker(Item item) =>
        !item.Excluded && item.Type != ControlType.Edit && !item.MenuRegion && !item.DataRegion;

    private Item Unique(string? name)
    {
        var matches = Matches(name);
        return matches.Length switch
        {
            1 => matches[0],
            0 => throw new Refusal("No visible control with that exact name was found. Use snapshot first."),
            _ => throw new Refusal("More than one control matched. Use a unique AutomationId."),
        };
    }

    // Count IDs before visibility and role filtering. Never read unrelated names or values.
    private (string? Id, string? Role, bool? Password) DescribeTarget(AutomationElement child) =>
        DescribeTarget(child, skipPrivate: false);

    private (string? Id, string? Role, bool? Password) DescribeTarget(AutomationElement child, bool skipPrivate)
    {
        if (child.Properties.ProcessId.ValueOrDefault != App.Pid)
            throw new Refusal("Cannot verify control ownership.");
        // UIA can omit the ID on chrome and structural nodes. An absent
        // ID cannot match, but descendants still participate in uniqueness.
        bool? secret = child.Properties.IsPassword.TryGetValue(out var password) ? password : null;
        if (skipPrivate && secret == true) return (null, null, true);
        return (child.Properties.AutomationId.ValueOrDefault,
            child.Properties.ControlType.TryGetValue(out var type) ? type.ToString() : null, secret);
    }

    private AutomationElement FormsTarget(Window window, string id) =>
        ControlIdentity.Unique<AutomationElement>(window, id, parent => parent.FindAllChildren(), DescribeTarget)
            ?? throw new Refusal("Missing, inaccessible or ambiguous AutomationId.");

    private AutomationElement ScopedTarget(Window window, string name) =>
        ControlIdentity.Scoped<AutomationElement>(window, name[7..].Split('/'),
            parent => parent.FindAllChildren(), DescribeTarget, VerifyReadable)
            ?? throw new Refusal("Map each window and control to a unique accessible AutomationId.");

    private Response FormsCheckpoint(Command command, bool scoped)
    {
        missingTabProperty = null;
        formsStage = FormsStage.Input;
        if (command.Name == null || !scoped && !Regex.IsMatch(command.Name, @"\A@id:[\w.-]{1,80}\z") ||
            IdentityCheck.SensitiveIdentifier.IsMatch(command.Name) ||
            string.IsNullOrWhiteSpace(command.Value))
            throw new Refusal("Expected a non-sensitive AutomationId and an exact value.");
        formsStage = FormsStage.Owner;
        var owner = CheckPin();
        var button = command.Op == "exactButtonText";
        bool rechecking = false;
        AutomationElement ResolveTarget()
        {
            formsStage = rechecking ? FormsStage.Recheck : FormsStage.Tree;
            var element = scoped ? ScopedTarget(Resolve(owner), command.Name) : FormsTarget(Resolve(owner), command.Name[4..]);
            formsStage = FormsStage.Target;
            if (element.ControlType != (button ? ControlType.Button : ControlType.Tab) ||
                element.Properties.AutomationId.ValueOrDefault != (scoped ? command.Name.Split('/')[^1] : command.Name[4..]))
                throw new Refusal("Cannot verify a unique Windows Forms control of the requested type.");
            VerifyReadable(element);
            return element;
        }

        bool ReadProperty(AutomationElement element, IntPtr handle)
        {
            formsStage = button ? FormsStage.ButtonNative : FormsStage.Selection;
            if (button) return App.ButtonCaption(owner, handle, command.Value);
            int count = 0, index = -1;
            AutomationElement? selected = null;
            foreach (var child in element.FindAllChildren())
            {
                if (child.Properties.ProcessId.ValueOrDefault != App.Pid)
                    throw new Refusal("Cannot verify tab ownership.");
                if (child.Properties.ControlType.ValueOrDefault != ControlType.TabItem) continue;
                count++;
                VerifyReadable(child, true);
                if (!TabProperty("SelectionItem", () => child.Patterns.SelectionItem.IsSupported))
                    throw new Refusal("Tab SelectionItem pattern is unavailable." +
                        (Backend == "uia2" ? " Start a new Windows session with UIA3." : ""));
                if (!IsSelected(child)) continue;
                if (selected != null) throw new Refusal("Ambiguous tab selection.");
                index = count - 1;
                selected = child;
            }
            if (selected == null || !IsSelected(selected))
                throw new Refusal("Cannot verify the selected tab.");
            if (IdentityCheck.SensitiveIdentifier.IsMatch(selected.Properties.AutomationId.ValueOrDefault ?? ""))
                throw new Refusal("Cannot inspect a sensitive tab.");
            // AccessibleName can be an unrelated alias. Only the native header is evidence.
            formsStage = FormsStage.TabNative;
            var selectionMatches = App.TabCaption(owner, handle, index, count, command.Value);
            formsStage = FormsStage.Selection;
            VerifyReadable(selected, true);
            if (!IsSelected(selected))
                throw new Refusal("The selected tab changed.");
            return selectionMatches;
        }

        var matched = ControlIdentity.ReadStable<AutomationElement>(ResolveTarget,
            element =>
            {
                formsStage = FormsStage.Handle;
                rechecking = true;
                return element.Properties.NativeWindowHandle.ValueOrDefault;
            }, ReadProperty)
            ?? throw new Refusal("The Windows Forms control changed during the checkpoint.");
        formsStage = FormsStage.Pin;
        if (CheckPin() != owner) throw new WindowChanged();
        return new(true, Matched: matched, Selected: selectedGroup.Length > 1, WindowToken: owner.Cookie.ToString());
    }

    private bool IsSelected(AutomationElement item) =>
        TabProperty("SelectionItem.IsSelected", () => item.Patterns.SelectionItem.Pattern.IsSelected.Value);

    private void VerifyReadable(AutomationElement element) => VerifyReadable(element, false);

    private void VerifyReadable(AutomationElement element, bool tabItem)
    {
        T Read<T>(string property, Func<T> read) => tabItem ? TabProperty(property, read) : read();
        if (element.Properties.ProcessId.ValueOrDefault != App.Pid ||
            Read("IsPassword", () => element.Properties.IsPassword.Value) ||
            Read("IsOffscreen", () => element.Properties.IsOffscreen.Value) ||
            !Read("IsEnabled", () => element.Properties.IsEnabled.Value))
            throw new Refusal("Cannot verify a readable control.");
        var bounds = Read("BoundingRectangle", () => element.BoundingRectangle);
        if (bounds.Width <= 0 || bounds.Height <= 0)
            throw new Refusal("Cannot verify a readable control.");
    }

    private AutomationElement FindNamed(string? name)
    {
        var element = Unique(name).Element;
        if (!element.Properties.IsEnabled.ValueOrDefault) throw new Refusal("That control is disabled.");
        return element;
    }

    private Response Lookup(string? name, string? panel)
    {
        Item item;
        if (panel == null) item = Unique(name);
        else
        {
            if (!panel.StartsWith("@id:", StringComparison.Ordinal) || name == null ||
                !name.StartsWith("@id:", StringComparison.Ordinal) || panel.Length <= 4 || name.Length <= 4)
                throw new Refusal("Expected two destination IDs.");
            item = IdentityCheck.DestinationEdit(Visible(Resolve(CheckPin())), panel[4..], name[4..],
                c => c.Id, c => c.Type == ControlType.Edit)
                ?? throw new Refusal("Destination panel and input are not visible together.");
        }
        var patterns = item.Element.GetSupportedPatterns().Select(p => p.Name).Distinct().Order().ToArray();
        var evidence = IdentityCheck.LookupEvidence(item.Password, item.Id, item.Name, item.Type == ControlType.Edit);
        var info = new LookupResult(item.Type.ToString(), item.Element.Properties.IsEnabled.ValueOrDefault, patterns,
            evidence.Sensitive, evidence.Name, panel != null);
        CheckPin();
        return new(true, Detail: info);
    }

    private async Task<Response> ShortcutTransition(Command command, Candidate owner, IntPtr before, long started,
        ConfirmationBudget? budget = null)
    {
        bool replay = budget != null;
        (string Foreground, string Focus, IntPtr Target) state = ("unknown", "unknown", IntPtr.Zero);
        ShortcutEvidence Evidence(string reason) =>
            new(reason, budget?.Scans ?? 0, budget?.ScanMs ?? 0, state.Foreground, state.Focus);
        Response Stop(string reason, string? identity = null)
        {
            pin = null;
            return new(false, Error: "Shortcut unconfirmed.", FocusRequired: replay, DestinationStatus: "unknown",
                IdentityReason: identity, ShortcutEvidence: Evidence(reason));
        }

        // A modeless child must be the only addition and directly owned.
        // Do not approve it until both full-tree scans agree.
        (Candidate Window, Candidate? Via, bool Modeless, IntPtr Focus) Destination()
        {
            var windows = App.Candidates();
            var current = windows.SingleOrDefault(OwnedDesktop.Active);
            if (current == default || windows.Length > 2) throw new WindowSetChanged();
            var modeless = windows.Length == 2;
            if (replay && !modeless) throw new WindowSetChanged();
            Candidate? via = null;
            if (current == owner) App.VerifyTarget(owner);
            else via = App.VerifyOwner(owner, current, modeless ? windows : []);
            state = App.ShortcutFocus(owner, before);
            App.Verify(current);
            return (current, via, modeless, state.Target);
        }

        try
        {
            if (budget == null)
            {
                // A later stamped menu selector must never redispatch this key.
                exploredKeys.Add(command.Name!);
                App.Shortcut(owner, int.Parse(command.Name![1..]), selectedGroup, before);
                budget = new ConfirmationBudget(started, Elapsed);
            }
            (Candidate Window, Candidate? Via, bool Modeless, IntPtr Focus)? seen = null;
            (string Name, string Id, ControlType Type) marker = default;
            bool observed = false, incomplete = false;
            while (budget.CanStart(Elapsed, seen != null))
            {
                await Task.Delay(150);
                if (!budget.CanStart(Elapsed, seen != null)) break;
                var current = Destination();
                if (current.Focus == IntPtr.Zero) return Stop("focus");
                var start = Elapsed;
                partial = depthLimit = foreignTree = skippedWindow = false;
                var (results, popup) = ShortcutScan(command.Expected, Resolve(current.Window), savedShortcut: replay);
                budget.Record(Elapsed - start);
                var end = Destination();
                if (popup) return Stop("menu");
                if (IncompleteShortcutScan) return Stop("incomplete");
                if (results.Length > 1) return Stop("ambiguous");
                if (end != current)
                {
                    // A new owned form can appear during the first slow scan of
                    // its launcher. Discard that empty source scan. The new
                    // destination still needs two independent stable reads.
                    if (ControlIdentity.AwaitingOwnedTransition(observed, results.Length,
                        current.Window == owner, end.Window != owner, end.Modeless, end.Focus != IntPtr.Zero))
                        continue;
                    return Stop("unstable");
                }
                if (results.Length == 0)
                {
                    incomplete |= partial;
                    seen = null;
                    continue;
                }
                var item = results[0];
                if (!SafeShortcutMarker(item))
                    return Stop("unsupported");
                observed = true;
                var identity = (item.Name, item.Id, item.Type);
                if (seen == current && marker == identity && budget.WithinLimit(Elapsed))
                {
                    if (current.Modeless)
                    {
                        var group = App.Candidates();
                        App.VerifyOwner(owner, current.Window, group);
                        selectedGroup = group;
                        chosen = current.Window;
                    }
                    if (current.Window != owner) identityPath = (owner, current.Window, current.Via);
                    pin = current.Window;
                    if (!replay) shortcutProof = new(current.Window, current.Focus, item.Name, item.Id, item.Type,
                        owner, before, Evidence("verified"));
                    return new(true, Matched: true, Scans: budget.Scans, ScanMs: budget.ScanMs,
                        Selected: current.Modeless, WindowToken: current.Window.Cookie.ToString(),
                        ShortcutEvidence: Evidence("verified"));
                }
                seen = current;
                marker = identity;
            }
            return Stop(observed ? "unstable" : incomplete || budget.Scans == 0 ? "incomplete" : "missing");
        }
        catch (Exception error)
        {
            try { state = App.ShortcutFocus(owner, before); }
            catch { state = ("unknown", "unknown", IntPtr.Zero); }
            return Stop(error switch
            {
                OwnerFailure => "ownership",
                WindowSetChanged or WindowChanged => "windows",
                _ => budget == null ? "dispatch" : "scan"
            }, (error as OwnerFailure)?.Reason);
        }
    }

    private async Task<Response> Transition(Command command)
    {
        var owner = CheckPin();
        long started = Elapsed;
        App.VerifyTarget(owner, selectedGroup);
        bool allowOwned = command.Op == "ownedShortcut";
        if (command.AllowOwnedWindow || (allowOwned && (selectedGroup.Length != 0 || !OwnedDesktop.IsRootWindow(owner))))
            throw new Refusal("Owned shortcut requires a single root window. No key sent.");
        IntPtr originalFocus = IntPtr.Zero;
        if (command.Op == "exploreShortcut")
        {
            shortcutExpected = command.Expected?.Trim();
            shortcutProof = null;
        }
        else if (command.Op != "shortcut" && !allowOwned)
        {
            depthLimit = foreignTree = skippedWindow = false;
            if (Matches(command.Expected).Length != 0)
                throw new Refusal("Expected result is already visible. No action sent.");
        }
        if (command.Op is "shortcut" or "ownedShortcut" or "exploreShortcut")
        {
            if (command.Name == null || !Regex.IsMatch(command.Name, @"\AF(?:[1-9]|1[0-2])\z"))
                throw new Refusal("Use a single function key F1 through F12.");
            bool explore = command.Op == "exploreShortcut";
            var focus = explore ? App.NavigationFocus(owner) : IntPtr.Zero;
            if (explore)
            {
                var fresh = Read(CheckPin(), true);
                if (string.IsNullOrEmpty(command.Value) || command.Value != fresh.ShortcutStamp ||
                    (fresh.Bindings!.TryGetValue(command.Name, out var binding)
                        ? binding.Length == 0 || binding != command.Marker
                        : command.Marker != ""))
                    throw new Refusal("Shortcut binding or focus changed. No key sent.");
                if (Matches(command.Expected).Length != 0 ||
                    (command.DestinationInput != null && Matches(command.DestinationInput).Length != 0))
                    throw new Refusal("Destination already visible. No key sent.");
            }
            // An inline menu can appear after stamp validation without moving native focus.
            depthLimit = foreignTree = skippedWindow = false;
            var source = ShortcutScan(command.Expected, Resolve(CheckPin()), savedShortcut: !explore);
            if (source.Popup) throw new Refusal("A menu is open. No key sent.");
            if (source.Matches.Length != 0)
                throw new Refusal("Expected result is already visible. No action sent.");
            if (IncompleteShortcutScan)
                throw new Refusal("Destination absence could not be verified. No key sent.");
            if (explore) return await ShortcutTransition(command, owner, focus, started);
            originalFocus = App.Shortcut(owner, int.Parse(command.Name[1..]), selectedGroup);
        }
        else
        {
            var button = FindNamed(command.Name);
            if (button.ControlType != ControlType.Button || !button.Patterns.Invoke.IsSupported)
                throw new Refusal("Submit requires an enabled, invokable button.");
            App.VerifyTarget(owner, selectedGroup);
            try { Activate(button, settle: false); }
            catch (UnknownActivation)
            {
                // A blocking WinForms modal can outlive the message timeout.
                // Only observe the requested result. Never invoke again.
            }
        }
        // Start observation within five seconds. A slow traversal can finish
        // later and earn one confirmation pass. Bound the entire operation
        // below the 25 s protocol timeout. Never submit the command a second time.
        var budget = new ConfirmationBudget(started, Elapsed);
        (Candidate Window, Candidate? Via)? seen = null;
        IntPtr seenFocus = IntPtr.Zero;
        bool observed = false, incomplete = false;
        while (budget.CanStart(Elapsed, seen != null))
        {
            await Task.Delay(150);
            if (!budget.CanStart(Elapsed, seen != null)) break;
            (Candidate Window, Candidate? Via) current;
            // Keep the original single-window and modal semantics, including
            // grid/document markers. Only a new pair needs modeless checks.
            try
            {
                var windows = App.Candidates();
                if (allowOwned && windows.Length == 2)
                    return await ShortcutTransition(command, owner, originalFocus, started, budget);
                current = CheckDestination(owner, windows);
            }
            catch (OwnerFailure failure)
            {
                var status = budget.WithinLimit(Elapsed)
                    ? ObserveBlocked(owner, command.Expected, failure) : "unknown";
                throw new Unconfirmed(failure.Message, status, failure.Reason);
            }
            // Inline menus can leave the underlying window and focus intact.
            // Check both native focus and UIA ancestry without excluding grids.
            bool shortcut = command.Op == "shortcut" || allowOwned;
            var focus = shortcut ? App.ShortcutFocus(owner, originalFocus).Target : IntPtr.Zero;
            var scanStart = Elapsed;
            partial = depthLimit = foreignTree = skippedWindow = false;
            var (results, popup) = shortcut
                ? ShortcutScan(command.Expected, Resolve(CheckPin()), savedShortcut: true)
                : (Matches(command.Expected), false);
            budget.Record(Elapsed - scanStart);
            if (results.Length > 1) throw new Unconfirmed("Result is ambiguous. Inspect before retrying.", "unknown");
            bool visible = results.Length == 1 && results[0].Type != ControlType.Edit;
            if (CheckDestination(owner) != current) throw new WindowChanged();
            if (shortcut && (IncompleteShortcutScan || popup || focus == IntPtr.Zero || App.ShortcutFocus(owner, originalFocus).Target != focus ||
                (visible && (results[0].MenuRegion || results[0].Excluded))))
                throw new Unconfirmed("Shortcut destination could not be confirmed.", "unknown");
            if (allowOwned && visible) throw new Unconfirmed("Expected an owned window.", "unknown");
            if (visible && seen == current && seenFocus == focus && budget.WithinLimit(Elapsed))
                return new(true, Matched: true, ScanMs: budget.ScanMs, Scans: budget.Scans,
                    Selected: selectedGroup.Length > 1, WindowToken: current.Window.Cookie.ToString());
            observed |= visible;
            incomplete |= partial || (results.Length > 0 && !visible);
            seen = visible ? current : null;
            seenFocus = focus;
        }
        throw new Unconfirmed($"Result not confirmed. Outcome unknown. {budget.Scans} scans took {budget.ScanMs} ms. Inspect before retrying.",
            IdentityCheck.Observation(observed ? 1 : 0, observed, incomplete || budget.Scans == 0));
    }

    // One read-only observation after a sent action, never a new probe API.
    // Do not pin this window, return its contents, or infer permission to act.
    private string ObserveBlocked(Candidate owner, string? expected, OwnerFailure failure)
    {
        if (failure.BlockedPath is not { } path) return "unknown";
        try
        {
            App.VerifyTarget(path.Child);
            partial = false;
            var results = Matches(expected, Resolve(path.Child));
            var status = IdentityCheck.Observation(results.Length,
                results.Length == 1 && results[0].Type != ControlType.Edit, partial);
            try { App.VerifyOwner(owner, path.Child, []); }
            catch (OwnerFailure again) when (again.Reason == failure.Reason && again.BlockedPath == path)
            {
                return status;
            }
        }
        catch { /* The original failure remains authoritative if observation is unsafe. */ }
        return "unknown";
    }

    private (Candidate Window, Candidate? Via) CheckDestination(Candidate owner, Candidate[]? windows = null)
    {
        windows ??= App.Candidates();
        if (windows.Length == 1 && windows[0] != owner)
        {
            var via = App.VerifyOwner(owner, windows[0], []);
            // An owned modal disables the modeless group. Discard its old
            // approval. Resuming in multiple windows requires a fresh choice.
            chosen = null;
            selectedGroup = [];
            pin = windows[0];
            return (windows[0], via);
        }
        ValidateSet(windows, owner);
        pin = owner;
        return (owner, null);
    }

    private Response Activate(AutomationElement element, bool settle = true)
    {
        Action activate;
        if (element.Patterns.Invoke.IsSupported) activate = element.Patterns.Invoke.Pattern.Invoke;
        else if (element.Patterns.SelectionItem.IsSupported) activate = element.Patterns.SelectionItem.Pattern.Select;
        else if (element.Patterns.Toggle.IsSupported) activate = element.Patterns.Toggle.Pattern.Toggle;
        else if (element.Patterns.ExpandCollapse.IsSupported) activate = element.Patterns.ExpandCollapse.Pattern.Expand;
        else throw new Refusal("No supported activation pattern. Inspect the control.");
        var button = element.ControlType == ControlType.Button && element.Patterns.Invoke.IsSupported
            ? element.Properties.NativeWindowHandle.ValueOrDefault : IntPtr.Zero;
        var owner = CheckPin();
        if (App.TryInvokeButton(owner, button))
        {
            // Closing a dialog briefly exposes both windows, or neither.
            // No input and no new pin until a fresh snapshot verifies ownership.
            if (settle && chosen == null) SettleButton(owner);
            else if (settle) pin = null;
        }
        else activate();
        return new(true);
    }

    private void SettleButton(Candidate owner)
    {
        var until = Elapsed + 1500;
        Candidate? last = null;
        bool requested = false;
        while (Elapsed < until)
        {
            Thread.Sleep(75);
            var windows = App.Candidates();
            if (windows.Length != 1) { last = null; continue; }
            var current = windows[0];
            if (current != owner) pin = null;
            if (current == last)
            {
                if (OwnedDesktop.Active(current)) return;
                if (current != owner && !requested)
                {
                    requested = true;
                    App.RequestFocus(current);
                }
            }
            last = current;
        }
        pin = null;
    }

    private Response Point(int? x, int? y)
    {
        var window = Resolve(CheckPin());
        var bounds = window.BoundingRectangle;
        if (x is null || y is null || x < 0 || y < 0 || x >= bounds.Width || y >= bounds.Height)
            throw new Refusal("Point outside the approved window.");
        var point = new Point(bounds.Left + x.Value, bounds.Top + y.Value);
        var matches = Visible(window).Where(c => Role(c.Type) == "button" &&
            c.Element.BoundingRectangle.Contains(point) && c.Element.Properties.IsEnabled.ValueOrDefault).Take(2).ToArray();
        if (matches.Length != 1) throw new Refusal("Image location needs one accessible, enabled control.");
        return Activate(matches[0].Element);
    }
    private static string Role(ControlType type) => type switch
    {
        ControlType.Button or ControlType.MenuItem or ControlType.TabItem or ControlType.TreeItem
            or ControlType.CheckBox or ControlType.RadioButton or ControlType.Hyperlink
            or ControlType.ListItem or ControlType.ComboBox => "button",
        ControlType.Edit => "input",
        _ => "text",
    };

    private static string RequireAllowedExecutable(string? path)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) || !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            throw new Refusal("launch requires an absolute .exe path.");
        var full = Path.GetFullPath(path);
        if (!File.Exists(full)) throw new Refusal("Application executable was not found.");
        var roots = (Environment.GetEnvironmentVariable("QA_BUDDY_DESKTOP_ALLOWLIST") ?? "")
            .Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Select(Path.GetFullPath).ToArray();
        if (roots.Length == 0 || !roots.Any(root => full.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)))
            throw new Refusal("Set QA_BUDDY_DESKTOP_ALLOWLIST to the application's installation directory before launch.");
        return full;
    }

    private static string RequireAllowedScreenshot(string? path)
    {
        var root = Environment.GetEnvironmentVariable("QA_BUDDY_DESKTOP_ARTIFACTS");
        if (string.IsNullOrWhiteSpace(root)) throw new Refusal("Set QA_BUDDY_DESKTOP_ARTIFACTS before saving screenshots.");
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) || !path.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
            throw new Refusal("screenshot requires an absolute .png path.");
        var allowed = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var full = Path.GetFullPath(path);
        if (!full.StartsWith(allowed, StringComparison.OrdinalIgnoreCase)) throw new Refusal("Screenshot path must be inside QA_BUDDY_DESKTOP_ARTIFACTS.");
        Directory.CreateDirectory(allowed);
        return full;
    }

    private void Close()
    {
        fills.Clear();
        clock.Stop();
        opening = false;
        pin = chosen = stable = null;
        selectedGroup = offered = windowOffer = [];
        verifiedOwner = null;
        ownerConfirmed = false;
        identityPath = null;
        if (instance == null) return;
        lastCount = instance.Count;
        Cleanup = "unverified";
        try { instance.Dispose(); Cleanup = "closed"; }
        finally { instance = null; }
    }

    public void Dispose()
    {
        Close();
        chromeProvider?.Dispose();
        automation?.Dispose();
    }
}

sealed record Command(string? Op, string? Path, string? Name, string? Value, int? X, int? Y, string? Backend,
    int? RequestId = null, bool Poll = false, int? Choice = null,
    string? Marker = null, string? Expired = null, bool Pinned = false, string? Expected = null, int TimeoutMs = 0, ExitControl[]? ExitControls = null, bool AllowOwnedWindow = false, string? DestinationInput = null);
sealed record LookupResult(string ControlType, bool Enabled, string[] Patterns, bool Sensitive = false, string? Name = null, bool PanelPresent = false);
sealed record Choice(int Number, bool Active);
sealed record Control(string Name, string Role, string AutomationId, string ControlType, bool Enabled, string? Selector, bool Chrome, int Depth, bool DirectTarget = false, string? FillReceipt = null, bool? Sensitive = null, bool TreeUnique = false, bool UniqueShortcutName = false, bool UniqueShortcutId = false, bool Expanded = false, bool MenuBarItem = false, bool Collapsed = false, string? HelpText = null, string? Description = null, string? ShortcutHint = null);
sealed record ShortcutEvidence(string Reason, int Scans, long ScanMs, string Foreground, string Focus);
sealed record Response(bool Ok, string? Error = null, string? Text = null, Control[]? Controls = null,
    string? Backend = null, bool Truncated = false, string? WindowIdentity = null, string? WindowToken = null,
    bool Partial = false, int? RequestId = null, string? Op = null, bool Pending = false,
    Choice[]? Choices = null, int Candidates = 0, long ElapsedMs = 0, string? Cleanup = null,
    bool? Matched = null, bool FocusRequired = false, LookupResult? Detail = null,
    bool Selected = false, long? ScanMs = null, int? Scans = null, string? IdentityReason = null, string? DestinationStatus = null,
    Control[]? Navigation = null, Control[]? NavigationHints = null, string? NavigationStamp = null, string[]? CoverageReasons = null,
    Dictionary<string, int>? NavigationExcluded = null, string? TaskStamp = null, string? ShortcutStamp = null,
    Dictionary<string, string>? Bindings = null, string[]? WindowPath = null, bool SensitiveRoot = false, ShortcutEvidence? ShortcutEvidence = null, bool? EditsComplete = null, EditHint[]? ExtraEdits = null, bool? VerifiesDestinationInput = null,
    string? ShortcutMatch = null, string? ShortcutFocus = null);
