using System.Globalization;

internal static class DateReceipt
{
    // Only normalize complete calendar dates. Never discard times, zones or a two-digit year.
    internal static string? Canonical(string? text, CultureInfo culture, bool readback)
    {
        if (string.IsNullOrEmpty(text) || culture.DateTimeFormat.Calendar is not GregorianCalendar)
            return null;
        var local = culture.DateTimeFormat.ShortDatePattern;
        if (!local.Contains("yyyy", StringComparison.Ordinal)) return null;
        var numeric = local.Replace("MM", "M").Replace("dd", "d");
        string[] formats = readback
            ? ["yyyy-MM-dd", numeric, "D", "G", numeric + " " + culture.DateTimeFormat.LongTimePattern,
               numeric + " h:mm:ss tt", numeric + " HH:mm:ss"]
            : ["yyyy-MM-dd", numeric];
        if (!DateTime.TryParseExact(text, formats, culture, DateTimeStyles.None, out var date) ||
            date.TimeOfDay != TimeSpan.Zero || date.Kind != DateTimeKind.Unspecified)
            return null;
        return date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    }
}
