using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace Toolbox
{
    public static class LocalData
    {
#if TOOLBOX_TEST_FIXTURES
        internal static readonly string ToolboxFolder = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "fixture-user-data");
#else
        internal static readonly string ToolboxFolder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ThongKhongToolbox");
#endif
        private static readonly string Folder = Path.Combine(ToolboxFolder, "Sling");
        public static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength = 24 * 1024 * 1024 }; }

        private static void Write(string path, byte[] content)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllBytes(temporary, content);
                if (File.Exists(path)) File.Replace(temporary, path, null);
                else File.Move(temporary, path);
            }
            finally { File.Delete(temporary); }
        }

        public static void Save<T>(string name, T value)
        {
            Write(Path.Combine(Folder, name + ".json"), Encoding.UTF8.GetBytes(Json().Serialize(value)));
        }

        public static T Load<T>(string name, T fallback)
        {
            var path = Path.Combine(Folder, name + ".json");
            return File.Exists(path) ? Json().Deserialize<T>(File.ReadAllText(path)) : fallback;
        }

        internal static T LoadPreferences<T>(string path, T fallback, Action<T> validate, Action recovered) where T : class
        {
            if (!File.Exists(path)) return fallback;
            try
            {
                var value = Json().Deserialize<T>(File.ReadAllText(path));
                if (value == null) throw new InvalidOperationException("Saved preferences are empty.");
                if (validate != null) validate(value);
                return value;
            }
            catch (Exception exception)
            {
                if (!Unreadable(exception) && !(exception is IOException) && !(exception is UnauthorizedAccessException)) throw;
                SetAside(path);
                if (recovered != null) recovered();
                return fallback;
            }
        }

        // True for files that exist but cannot be decrypted or parsed (damaged, edited,
        // or protected for another Windows user or PC).
        internal static bool Unreadable(Exception exception)
        {
            return exception is CryptographicException || exception is ArgumentException ||
                exception is InvalidOperationException || exception is FormatException;
        }

        // Keep an unreadable file for inspection instead of deleting it, so startup can continue.
        internal static void SetAside(string path)
        {
            var aside = path + ".unreadable-" + DateTime.Now.ToString("yyyyMMdd-HHmmss", System.Globalization.CultureInfo.InvariantCulture) + "-" + Guid.NewGuid().ToString("N");
            try { File.Move(path, aside); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        internal static string SettingsPath(string name) { return Path.Combine(Folder, name + ".json"); }

        internal static void SaveSecret<T>(string path, T value)
        {
            var bytes = Encoding.UTF8.GetBytes(Json().Serialize(value));
            try { Write(path, ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser)); }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }

        internal static T LoadSecret<T>(string path) where T : class
        {
            if (!File.Exists(path)) return null;
            var bytes = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser);
            try { return Json().Deserialize<T>(Encoding.UTF8.GetString(bytes)); }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }
    }
}
