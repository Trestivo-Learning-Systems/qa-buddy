// Identity is evaluated on the runner before the display inventory is ranked
// or limited. Only the outcome goes back to the runner, never the full tree.
internal static class IdentityCheck
{
    public static bool Expired(IEnumerable<string> labels, string? expired) =>
        !string.IsNullOrWhiteSpace(expired) && labels.Any(s => s.Contains(expired, StringComparison.Ordinal));

    public static bool Matches(IEnumerable<(string Type, string Name)> visible, string expected, string? expired,
        bool unique = false)
    {
        if (string.IsNullOrWhiteSpace(expected)) return false;
        int count = 0;
        foreach (var (type, name) in visible)
        {
            if (!string.IsNullOrWhiteSpace(expired) && name.Contains(expired, StringComparison.Ordinal))
                return false;
            // An editable value, selection or an arbitrary top-level title cannot prove identity.
            if (type is "Text" or "Button" or "MenuItem" or "Hyperlink" or "StatusBar")
                if (name.Trim().Equals(expected.Trim(), StringComparison.Ordinal)) count++;
        }
        return unique ? count == 1 : count > 0;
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
