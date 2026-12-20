using System.Text.RegularExpressions;

// Every child seen during launch must survive to the reviewed UIA scan.
// Only the pending sign-in label may transition to the identity marker.
internal sealed class SignInChildren
{
    private readonly Dictionary<IntPtr, string?> shown = new();
    private bool ambiguous;
    private IntPtr pending, renamed;
    internal const string PendingCaption = "Signing in";

    public void ObserveName(IntPtr handle, int objectId, int child)
    {
        if (pending == IntPtr.Zero || handle != pending || renamed != IntPtr.Zero || child != 0 ||
            (objectId != 0 && objectId != -4 /* OBJID_CLIENT */))
            ambiguous = true;
        else renamed = handle;
    }

    public void Observe(IntPtr handle, string? caption = null)
    {
        if (handle == IntPtr.Zero || shown.Count > 65) ambiguous = true;
        else if (shown.TryAdd(handle, caption))
        {
            if (caption != PendingCaption) return;
            if (pending != IntPtr.Zero) ambiguous = true;
            pending = handle;
        }
        else if (shown[handle] != caption)
        {
            // Duplicate show notifications can straddle sign-in. Never
            // overwrite evidence of an earlier conflicting caption.
            if (handle == pending && shown[handle] == PendingCaption && caption != null)
                shown[handle] = caption;
            else ambiguous = true;
        }
    }

    public bool ReviewedBy(ExitInventory inventory) =>
        !ambiguous && inventory.Verified && (pending == IntPtr.Zero || inventory.IsMarker(pending)) &&
        shown.All(pair => inventory.Contains(pair.Key) &&
            (pair.Value == null || pair.Value == PendingCaption || inventory.MatchesCaption(pair.Key, pair.Value)));
}

internal sealed record ExitControl(string Id, string Role, string Name);

internal sealed class ExitInventory(ExitControl[]? controls = null)
{
    private readonly ExitControl[] expected = controls ?? [];
    private readonly Dictionary<string, IntPtr> matched = new();
    private readonly Dictionary<IntPtr, string?> handles = new();
    private IntPtr markerHandle;
    private bool seen, unexpected;

    public void Observe(string role, bool password, IntPtr handle, string? name, string marker, string? id = null, bool nativeGroup = false)
    {
        if (password || (handle != IntPtr.Zero && !handles.TryAdd(handle, name)))
        {
            unexpected = true;
            return;
        }
        if (name == marker && !seen && IdentityCheck.CanShowMarker(role, marker))
        {
            seen = true;
            markerHandle = handle;
            return;
        }
        // Only an explicitly mapped, native group box can be structural.
        // The caller still walks and verifies every descendant separately.
        var supported = role is "Text" or "Button" || (role == "Group" && nativeGroup && handle != IntPtr.Zero);
        if (name == marker || string.IsNullOrWhiteSpace(name) || !supported ||
            string.IsNullOrEmpty(id) || IdentityCheck.SensitiveIdentifier.IsMatch(id) ||
            !expected.Contains(new ExitControl(id, role, name)) || !matched.TryAdd(id, handle))
            unexpected = true;
    }

    public bool Verified => seen && !unexpected && expected.Length <= 64 && matched.Count == expected.Length;
    public bool Contains(IntPtr handle) => Verified && handles.ContainsKey(handle);
    public bool MatchesCaption(IntPtr handle, string caption) =>
        Verified && handles.TryGetValue(handle, out var reviewed) && reviewed == caption;
    public bool IsMarker(IntPtr handle) => Verified && handle == markerHandle;
    public bool SameAs(ExitInventory prior) => Verified && prior.Verified && markerHandle == prior.markerHandle &&
        matched.Count == prior.matched.Count && matched.All(pair => prior.matched.TryGetValue(pair.Key, out var h) && h == pair.Value);
}

internal readonly record struct DropdownItemState(int ProcessId, bool Enabled, bool Password, bool Sensitive, bool ListItem)
{
    public bool IsSafe(int owner) => ProcessId == owner && Enabled && !Password && !Sensitive && ListItem;
}

// Pin the popup for one selection. Neither a different UIA list in the
// same process nor a recreated native list can inherit the inspected rows.
internal sealed class DropdownOwnership(Func<IntPtr> nativeList, int owner)
{
    private IntPtr pinned;

    public static int WhileExpanded(Action expand, Func<int> inspectAndSelect, Action closeIfOpen)
    {
        try
        {
            // A provider can open the popup before reporting an expansion failure.
            expand();
            return inspectAndSelect();
        }
        finally
        {
            closeIfOpen();
        }
    }

    public bool Matches(IntPtr providerList, string identifier)
    {
        if (IdentityCheck.SensitiveIdentifier.IsMatch(identifier) || providerList == 0 || providerList != nativeList() ||
            (pinned != 0 && pinned != providerList)) return false;
        pinned = providerList;
        return true;
    }

    public bool TrySelect(IntPtr providerList, string identifier, int index, string expected,
        Func<IEnumerable<string>> readLabels, Func<DropdownItemState> readItem,
        Func<IntPtr> selectionContainer, (int Count, int Index) initial,
        Func<(int Count, int Index)> readState, Action select)
    {
        if (pinned == 0 || !Matches(providerList, identifier) ||
            !readItem().IsSafe(owner) || selectionContainer() != pinned) return false;
        // Managed labels can change independently of native strings. Require
        // the same single match in a fresh enumeration before dispatch.
        int position = 0;
        bool found = false;
        foreach (var label in readLabels())
        {
            if (label == expected)
            {
                if (position != index) return false;
                found = true;
            }
            position++;
        }
        if (!found || position != initial.Count || !readItem().IsSafe(owner) ||
            selectionContainer() != pinned || readState() != initial) return false;
        // Even the final state read can recreate the native popup.
        if (nativeList() != pinned) return false;
        select();
        return true;
    }
}

internal sealed record EditHint(string Name, string AutomationId, bool Enabled);

// Identity is evaluated on the runner before the display inventory is ranked
// or limited. Only the outcome goes back to the runner, never the full tree.
internal static class IdentityCheck
{
    // A client hook cannot corroborate a desktop event from a broker.
    // Require stable attribution all the way through the owner chain.
    internal enum EventSource { Unknown, Client, Unrelated }

    public static bool NativeGroup(string name, int style) =>
        (style & 0xF) == 7 /* BS_GROUPBOX */ && OrdinaryControlClass(name) &&
        (name.Equals("BUTTON", StringComparison.OrdinalIgnoreCase) ||
            name.StartsWith("WindowsForms10.BUTTON.", StringComparison.OrdinalIgnoreCase));

    public static bool OrdinaryControlClass(string name) =>
        Regex.IsMatch(name, @"\A(?:WindowsForms10\.(?:STATIC|BUTTON|EDIT)\.[a-z0-9_.-]+|STATIC|BUTTON|EDIT)\z",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    public static EventSource AttributeEvent(IntPtr window, int client, uint eventThread, bool clientHook,
        Func<IntPtr, (uint Thread, int Pid)> identify, Func<IntPtr, IntPtr> owner,
        Func<int, bool> inJob)
    {
        if (window == IntPtr.Zero || eventThread == 0) return EventSource.Unknown;
        var sender = identify(window);
        if (sender.Thread != eventThread || sender.Pid == 0) return EventSource.Unknown;
        if (sender.Pid == client) return EventSource.Client;
        if (clientHook || !UnrelatedWindow(window, client, eventThread, identify, owner, sender.Pid, inJob))
            return EventSource.Unknown;
        return EventSource.Unrelated;
    }

    public static bool UnrelatedWindow(IntPtr window, int client, uint eventThread,
        Func<IntPtr, (uint Thread, int Pid)> identify, Func<IntPtr, IntPtr> owner, int expectedPid,
        Func<int, bool> inJob)
    {
        for (int depth = 0; depth < 32; depth++)
        {
            var before = identify(window);
            if (before.Thread == 0 || before.Pid == 0 || before.Pid == client || inJob(before.Pid) ||
                (depth == 0 && (before.Thread != eventThread || before.Pid != expectedPid))) return false;
            var next = owner(window);
            var after = identify(window);
            if (after != before) return false;
            if (next == IntPtr.Zero) return true;
            window = next;
        }
        return false;
    }

    internal static readonly Regex SensitiveIdentifier = new(
        @"pass|token|secret|credential|otp|key|cvv|cvc|(?-i:(?:^|[^a-zA-Z]|(?<=[a-z])(?=P))[Pp][Ii][Nn](?=$|[^a-zA-Z]|[A-Z][a-z]))|(?:^|[^a-z]|security|card|payment|enter|confirm|txt|user|atm)pin(?:$|[^a-z]|code|number|entry|input|field|box|edit|value|text)|(?:one[_.\-\p{Pd}\u2212]?time|verification|authenticator|recovery|security|2fa|mfa)[_.\-\p{Pd}\u2212]?code",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    internal static bool SensitiveLookup(bool? password, string id, string name) =>
        password != false || SensitiveId(id) || SensitiveId(name);

    internal static (bool Sensitive, string? Name) LookupEvidence(bool? password, string id, string name, bool edit)
    {
        var sensitive = SensitiveLookup(password, id, name);
        // Missing evidence must remain distinct from a genuinely unnamed edit.
        return (sensitive, sensitive || !edit || name.Length > 180 ? null : name);
    }

    internal static bool AdvertisesKey(string key, params string?[] values) =>
        Regex.IsMatch(key, @"\AF(?:[1-9]|1[0-2])\z") &&
        values.Any(value => value != null && Regex.IsMatch(value, @"(?<![a-z0-9])" + key + @"(?![a-z0-9])",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant));

    internal static bool MenuEvidenceMatches(string caption, params string?[] evidence)
    {
        var parts = caption.Split(' ', 2);
        if (parts.Length != 2) return false;
        var allowed = new[] { parts[0], parts[1], caption, $"{parts[1]} ({parts[0]})" };
        return evidence.All(value => string.IsNullOrEmpty(value) ||
            allowed.Contains(value, StringComparer.OrdinalIgnoreCase));
    }

    internal static bool NavigationAction(string type) =>
        type is "Button" or "Custom" or "MenuItem" or "TabItem" or "TreeItem" or "Hyperlink";

    internal static bool NeedsNavigationMetadata(bool chrome, string type) =>
        chrome || NavigationAction(type);

    // Disabled controls can still contradict a shortcut. Only actionable
    // controls have already supplied their metadata through the click index.
    internal static bool HintSource(bool chrome, string type) =>
        NavigationAction(type) || (chrome && type is ("Pane" or "Text"));

    internal static bool HintCandidate(bool actionable, bool data, bool? password, string id, Action omitted)
    {
        if (data) return false;
        if (password != false || SensitiveId(id))
        {
            // Withhold the entire hint, including its tooltip, and veto key approval.
            omitted();
            return false;
        }
        return !actionable;
    }

    internal static (string Name, string Id) HintIdentity(string name, string id, Action omitted) =>
        (NavigationText(name, omitted) ?? "", NavigationText(id, omitted) ?? "");

    internal static string? NavigationText(string? text, Action omitted)
    {
        text = text?.Trim();
        if (string.IsNullOrEmpty(text)) return null;
        if (text.Length <= 120 && !text.Any(char.IsControl)) return text;
        omitted();
        return null;
    }

    // A partial set cannot prove that an edit was absent before navigation.
    internal static EditHint[]? ExtraEdits(IEnumerable<(string Name, string Id, bool Enabled, bool? Password)> edits)
    {
        var result = new List<EditHint>();
        foreach (var edit in edits)
        {
            if (result.Count == 256 || SensitiveLookup(edit.Password, edit.Id, edit.Name) ||
                edit.Name.Length > 180 || edit.Id.Length > 180) return null;
            result.Add(new(edit.Name, edit.Id, edit.Enabled));
        }
        return result.Count == 0 ? null : result.ToArray();
    }

    internal static T? DestinationEdit<T>(IEnumerable<T> visible, string panel, string input,
        Func<T, string> id, Func<T, bool> edit) where T : class
    {
        var pair = visible.Where(item => id(item) == panel || id(item) == input).Take(3).ToArray();
        if (panel == input || pair.Length != 2 ||
            !pair.Any(item => id(item) == panel && !edit(item))) return null;
        return pair.FirstOrDefault(item => id(item) == input && edit(item));
    }

    internal static bool NavigationName(string name) =>
        name.Length <= 120 && !name.Any(char.IsControl) &&
        Regex.IsMatch(name, @"\b(?:F(?:[1-9]|1[0-2])|search|look\s*up|find|browse|query)\b",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    internal static T[] NavigationHints<T>(IEnumerable<T> metadata,
        Func<T, (string Name, string? Help, string? Description, string? Key)> labels, out bool overflow)
    {
        var hints = metadata.Where(item =>
        {
            var (name, help, description, key) = labels(item);
            return NavigationName(name) || help != null || description != null || key != null;
        }).Take(65).ToArray();
        overflow = hints.Length > 64;
        return overflow ? hints[..64] : hints;
    }

    internal static void AddBinding(Dictionary<string, string> bindings, string key, string? selector,
        bool enabled, bool ordinaryButton, bool customInvoke)
    {
        bindings[key] = enabled && (ordinaryButton || customInvoke) && selector != null &&
            !bindings.ContainsKey(key) ? selector : "";
    }

    internal static bool SensitiveId(string id) =>
        SensitiveIdentifier.IsMatch(id) || SensitiveIdentifier.IsMatch(Regex.Replace(id, @"[\s\uFEFF]", ""));

    internal static (bool Sensitive, string[]? Path) DiscoveryRoot(string? id)
    {
        if (string.IsNullOrEmpty(id)) return (false, null);
        // Check both forms before dropping unsupported IDs. Never use a
        // normalized value as a selector for a different window.
        if (SensitiveId(id))
            return (true, null);
        return (false, Regex.IsMatch(id, @"\A[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,79}\z") ? new[] { id } : null);
    }

    public static string Observation(int matches, bool eligible, bool incomplete) => matches switch
    {
        1 when eligible => "observed",
        0 when !incomplete => "notObserved",
        _ => "unknown",
    };

    public static string? VisibilityFailure(bool intermediate, bool visible, bool minimized)
    {
        if (minimized) return intermediate ? "intermediateMinimized" : "rootMinimized";
        if (!visible) return intermediate ? "intermediateHidden" : "rootHidden";
        return null;
    }

    public static string? LinkFailure(IntPtr actual, IntPtr expected)
    {
        if (actual == IntPtr.Zero) return "ownerAbsent";
        return actual == expected ? null : "ownerDifferent";
    }

    // An invisible intermediate alone cannot establish a path to the root.
    // An unproven link must prevent even the one post-action observation.
    public static (bool Linked, string? Failure) IntermediateOwner(IntPtr actual, IntPtr expected, string? visibility)
    {
        if (actual == IntPtr.Zero) return (false, "intermediateOwnerAbsent");
        if (actual != expected) return (false, "intermediateOwnerDifferent");
        return (true, visibility);
    }

    public static string FromOwner(string owner, string intermediate, bool viaIntermediate)
    {
        if (intermediate == "expired" || owner == "expired") return "ownerExpired";
        if (intermediate == "ambiguous" || owner == "ambiguous") return "ownerAmbiguous";
        if (owner != "matched") return "ownerMissing";
        return viaIntermediate ? "chainMatched" : "ownerMatched";
    }

    public static bool CanShowMarker(string type, string name) =>
        (type is "Text" or "Button" or "MenuItem" or "Hyperlink" or "StatusBar") &&
        !string.IsNullOrWhiteSpace(name);

    public static string Evidence(IEnumerable<(string Type, string Name)> visible, string expected, string? expired)
    {
        if (string.IsNullOrWhiteSpace(expected)) return "missing";
        int count = 0;
        bool conflicting = false;
        foreach (var (type, name) in visible)
        {
            if (!string.IsNullOrWhiteSpace(expired) && name.Contains(expired, StringComparison.Ordinal))
                return "expired";
            if (CanShowMarker(type, name))
            {
                if (name.Trim().Equals(expected.Trim(), StringComparison.Ordinal)) count++;
                else if (name.Contains(expected, StringComparison.Ordinal)) conflicting = true;
            }
        }
        if (count > 1 || conflicting) return "ambiguous";
        return count == 1 ? "matched" : "missing";
    }
}

// Timing is based on one monotonic clock. Neither a stalled provider nor a
// series of transient matches extends the overall runner command deadline.
internal sealed class ConfirmationBudget(long commandStart, long sent)
{
    public long ScanMs { get; private set; }
    public int Scans { get; private set; }
    public bool WithinLimit(long now) => now - commandStart < 22000 && now - sent < 15000;
    public bool CanStart(long now, bool confirming) => WithinLimit(now) && (now - sent < 5000 || confirming);
    public void Record(long ms) { Scans++; ScanMs += ms; }
}

// Blocked subtrees still participate in AutomationId uniqueness. Only inspect
// identity and eligibility metadata, never captions, values or patterns.
internal static class ControlIdentity
{
    // Reserve the path prefix even when a visible label is an exact match.
    public static bool IsScopedSelector(string? name) =>
        name?.TrimStart().StartsWith("@scope:", StringComparison.Ordinal) == true;

    // UIA wrappers can be recreated between scans. Compare the HWND captured
    // before the read with a fresh lookup, never a cached element property.
    public static bool? ReadStable<T>(Func<T?> resolve, Func<T, nint> handle,
        Func<T, nint, bool> read) where T : class
    {
        var target = resolve();
        if (target == null) return null;
        var original = handle(target);
        if (original == 0) return null;
        var matched = read(target, original);
        var current = resolve();
        if (current == null || handle(current) != original) return null;
        return matched;
    }

    public static bool ExactName(string? actual, string expected) =>
        string.Equals(actual, expected, StringComparison.Ordinal);

    public static T? Scoped<T>(T root, string[] path, Func<T, IEnumerable<T>> children,
        Func<T, (string? Id, string? Role, bool? Password)> describe, Action<T> verify) where T : class
    {
        if (path.Length is < 2 or > 9 || describe(root).Id != path[0]) return null;
        for (int i = 1; i < path.Length; i++)
        {
            var next = Unique(root, path[i], children, describe, scoped: true, window: i < path.Length - 1);
            if (next == null) return null;
            verify(next);
            root = next;
        }
        return root;
    }

    internal static bool Inaccessible(string? role, bool? password) =>
        password != false || role is null or "Window" or "TitleBar" or "Custom" or "Document" or "DataGrid";

    // An unreadable name could duplicate a visible destination. Keep it
    // distinct from a known empty name without querying private text.
    internal static bool AwaitingOwnedTransition(bool observed, int matches, bool fromSource, bool newWindow,
        bool owned, bool focused) => !observed && matches == 0 && fromSource && newWindow && owned && focused;

    internal static bool CanCompareShortcut(string key, bool idsOnly) =>
        !idsOnly || (key.StartsWith("@id:", StringComparison.Ordinal) && key.Length > 4);

    // This permits comparing structural IDs only, never reading private names.
    internal static bool StandardChromeStructure(string role, int level, bool? primary, bool? alternate) =>
        primary != true && alternate != true && level switch
        {
            0 => role == "TitleBar",
            1 => role is "MenuBar" or "Button",
            2 => role == "MenuItem",
            _ => false
        };

    internal static string? ExcludedName(bool? password, Func<string?> readName) =>
        password == false ? readName()?.Trim() ?? "" : null;

    // A provider can disappear while enumerating excluded chrome. Keep the
    // ordinary inventory, but reject both ID verification and shortcut proof.
    internal static bool TryScanExcluded(DiscoveryIds? ids, Action scan)
    {
        try { scan(); return true; }
        catch (Exception)
        {
            ids?.SkipPassword();
            return false;
        }
    }

    // Discovery records each raw ID before visibility filtering. Only an exact,
    // accessible occurrence can qualify, and every other occurrence vetoes it.
    internal sealed class DiscoveryIds
    {
        private readonly Dictionary<string, bool> ids = new(StringComparer.Ordinal);
        private bool complete = true;

        public void Observe(string? id, bool accessible)
        {
            if (!string.IsNullOrEmpty(id) && !ids.TryAdd(id, accessible)) ids[id] = false;
        }

        // A private subtree can conceal duplicate IDs. This veto applies only
        // to reviewed bindings, leaving ordinary task coverage unchanged.
        public void SkipPassword() => complete = false;

        public bool Verified(string id) => complete && ids.GetValueOrDefault(id);

        // Child windows and title bars are outside the visible inventory but
        // inside unqualified lookup. Read only structural metadata there.
        public void Excluded<T>(T parent, int depth, Func<T, IEnumerable<T>> children,
            Func<T, (string? Id, string? Role, bool? Password)> describe)
        {
            if (!complete) return;
            if (depth > 40) { complete = false; return; }
            try
            {
                foreach (var child in children(parent))
                {
                    var info = describe(child);
                    Observe(info.Id, false);
                    if (info.Password == true) { SkipPassword(); return; }
                    Excluded(child, depth + 1, children, describe);
                    if (!complete) return;
                }
            }
            catch (Exception) { complete = false; } // Keep ordinary navigation available.
        }
    }

    public static T? Unique<T>(T root, string id, Func<T, IEnumerable<T>> children,
        Func<T, (string? Id, string? Role, bool? Password)> describe,
        bool scoped = false, bool window = false) where T : class
    {
        T? target = null;
        bool Visit(T parent, int depth, bool blocked)
        {
            if (depth > 40) return false;
            foreach (var child in children(parent))
            {
                var info = describe(child);
                // Missing metadata must not authorize a target or hide duplicates.
                var inaccessible = blocked || Inaccessible(info.Role, info.Password);
                if (info.Id == id)
                {
                    if (target != null) return false;
                    if (window ? blocked || info.Password != false || info.Role != "Window" : inaccessible)
                        return false;
                    target = child;
                }
                // Count the window itself here. Only an explicit path segment
                // enters it. Legacy unqualified IDs still require tree-wide uniqueness.
                if (scoped && info.Role == "Window") continue;
                if (!Visit(child, depth + 1, inaccessible)) return false;
            }
            return true;
        }
        return Visit(root, 1, false) ? target : null;
    }
}

// IsWow64Process2 reports UNKNOWN for native clients. A nonzero machine
// identifies the emulated client, which can itself be 64-bit on ARM64.
internal static class TabItemLayout
{
    public static int PointerSize(ushort machine, ushort native, int readerSize)
    {
        const ushort Unknown = 0, I386 = 0x014c, ArmNt = 0x01c4, Amd64 = 0x8664, Arm64 = 0xaa64;
        return (machine, native) switch
        {
            (Unknown, I386 or ArmNt) or (I386, Amd64 or Arm64) or (ArmNt, Arm64) => 4,
            (Unknown, Amd64 or Arm64) or (Amd64, Arm64) when readerSize == 8 => 8,
            _ => 0
        };
    }

    // TCITEMW has three DWORDs before the aligned pszText, then cchTextMax.
    public static void WriteHeader(byte[] buffer, int pointerSize, ulong text, int capacity)
    {
        buffer[0] = 1; // TCIF_TEXT
        if (pointerSize == 8) BitConverter.GetBytes(text).CopyTo(buffer, 16);
        else if (pointerSize == 4) BitConverter.GetBytes(checked((uint)text)).CopyTo(buffer, 12);
        else throw new ArgumentOutOfRangeException(nameof(pointerSize));
        BitConverter.GetBytes(capacity).CopyTo(buffer, pointerSize == 8 ? 24 : 16);
    }
}
