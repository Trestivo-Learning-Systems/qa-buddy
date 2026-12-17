// Identity is evaluated on the runner before the display inventory is ranked
// or limited. Only the outcome goes back to the runner, never the full tree.
internal static class IdentityCheck
{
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

    public static string Evidence(IEnumerable<(string Type, string Name)> visible, string expected, string? expired)
    {
        if (string.IsNullOrWhiteSpace(expected)) return "missing";
        int count = 0;
        bool conflicting = false;
        foreach (var (type, name) in visible)
        {
            if (!string.IsNullOrWhiteSpace(expired) && name.Contains(expired, StringComparison.Ordinal))
                return "expired";
            if (type is "Text" or "Button" or "MenuItem" or "Hyperlink" or "StatusBar")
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
