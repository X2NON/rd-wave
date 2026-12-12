using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace RdPlayer
{
    public class RdException : Exception
    {
        public readonly int Status;
        public readonly int Code;

        public RdException(string message, int status, int code) : base(message)
        {
            Status = status;
            Code = code;
        }
    }

    public class DeviceCode
    {
        public string Device;
        public string User;
        public int Interval;
        public int ExpiresIn;
    }

    /// <summary>
    /// Talks to the Real-Debrid REST API. Sign-in is either the device-code flow for
    /// open-source apps or an API token the user pastes; either way the credentials are
    /// stored encrypted for the current Windows user (DPAPI) and never logged.
    /// </summary>
    public class RdClient
    {
        const string OpenSourceClientId = "X245A4XAIBGVM";
        const string DeviceGrant = "http://oauth.net/grant_type/device/1.0";
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("RD Player auth v1");

        readonly string apiBase;
        readonly string authFile;
        readonly HttpClient http = new HttpClient();
        readonly SemaphoreSlim refreshLock = new SemaphoreSlim(1, 1);
        Dictionary<string, object> auth;

        public RdClient()
        {
            string env = Environment.GetEnvironmentVariable("RDPLAYER_API_BASE");
            apiBase = string.IsNullOrEmpty(env) ? "https://api.real-debrid.com" : env.TrimEnd('/');
            authFile = Path.Combine(Paths.DataDir, "auth.bin");
            http.Timeout = TimeSpan.FromSeconds(30);
            LoadAuth();
        }

        public bool HasAuth
        {
            get { return auth != null; }
        }

        bool IsOAuth
        {
            get { return auth != null && Json.S(auth, "mode") == "oauth"; }
        }

        // ---------- stored credentials ----------

        void LoadAuth()
        {
            try
            {
                if (!File.Exists(authFile)) return;
                byte[] plain = ProtectedData.Unprotect(File.ReadAllBytes(authFile), Entropy, DataProtectionScope.CurrentUser);
                auth = Json.Parse(Encoding.UTF8.GetString(plain)) as Dictionary<string, object>;
                if (auth != null && string.IsNullOrEmpty(Json.S(auth, "access"))) auth = null;
            }
            catch (Exception ex)
            {
                Paths.Log("auth load failed: " + ex.GetType().Name);
                auth = null;
            }
        }

        void SaveAuth()
        {
            try
            {
                byte[] plain = Encoding.UTF8.GetBytes(Json.Write(auth));
                File.WriteAllBytes(authFile, ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser));
            }
            catch (Exception ex)
            {
                Paths.Log("auth save failed: " + ex.GetType().Name);
            }
        }

        public void SignOut()
        {
            auth = null;
            try { if (File.Exists(authFile)) File.Delete(authFile); }
            catch { }
        }

        // ---------- sign-in ----------

        public async Task<DeviceCode> StartDevice()
        {
            object r = await Send(HttpMethod.Get,
                apiBase + "/oauth/v2/device/code?client_id=" + OpenSourceClientId + "&new_credentials=yes",
                null, false, false);
            DeviceCode d = new DeviceCode();
            d.Device = Json.S(r, "device_code");
            d.User = Json.S(r, "user_code");
            d.Interval = (int)Math.Max(1, Math.Min(30, Json.L(r, "interval")));
            d.ExpiresIn = (int)Json.L(r, "expires_in");
            if (d.ExpiresIn <= 0) d.ExpiresIn = 600;
            if (string.IsNullOrEmpty(d.Device) || string.IsNullOrEmpty(d.User))
                throw new Exception("Real-Debrid didn't return a sign-in code.");
            return d;
        }

        /// <summary>True once the user has approved the code and tokens are stored.</summary>
        public async Task<bool> PollDevice(DeviceCode d)
        {
            object r;
            try
            {
                r = await Send(HttpMethod.Get,
                    apiBase + "/oauth/v2/device/credentials?client_id=" + OpenSourceClientId + "&code=" + Uri.EscapeDataString(d.Device),
                    null, false, false);
            }
            catch (RdException)
            {
                return false;   // the endpoint answers with an error until the code is approved
            }
            string clientId = Json.S(r, "client_id");
            string clientSecret = Json.S(r, "client_secret");
            if (string.IsNullOrEmpty(clientId) || string.IsNullOrEmpty(clientSecret)) return false;

            object t = await Token(clientId, clientSecret, d.Device);
            Dictionary<string, object> a = new Dictionary<string, object>();
            a["mode"] = "oauth";
            a["clientId"] = clientId;
            a["clientSecret"] = clientSecret;
            ApplyToken(a, t);
            auth = a;
            SaveAuth();
            return true;
        }

        public async Task UseApiToken(string token)
        {
            Dictionary<string, object> previous = auth;
            Dictionary<string, object> a = new Dictionary<string, object>();
            a["mode"] = "token";
            a["access"] = token;
            auth = a;
            try
            {
                await Get("/rest/1.0/user");
            }
            catch
            {
                auth = previous;
                throw;
            }
            SaveAuth();
        }

        Task<object> Token(string clientId, string clientSecret, string code)
        {
            Dictionary<string, string> form = new Dictionary<string, string>();
            form["client_id"] = clientId;
            form["client_secret"] = clientSecret;
            form["code"] = code;
            form["grant_type"] = DeviceGrant;
            return Send(HttpMethod.Post, apiBase + "/oauth/v2/token", form, false, false);
        }

        static void ApplyToken(Dictionary<string, object> a, object t)
        {
            string access = Json.S(t, "access_token");
            if (string.IsNullOrEmpty(access)) throw new Exception("Real-Debrid didn't return an access token.");
            a["access"] = access;
            string refresh = Json.S(t, "refresh_token");
            if (!string.IsNullOrEmpty(refresh)) a["refresh"] = refresh;
            long seconds = Json.L(t, "expires_in");
            if (seconds <= 0) seconds = 3600;
            a["expires"] = DateTime.UtcNow.AddSeconds(seconds).Ticks.ToString(CultureInfo.InvariantCulture);
        }

        async Task<bool> Refresh(string staleAccess)
        {
            await refreshLock.WaitAsync();
            try
            {
                if (!IsOAuth) return false;
                if (Json.S(auth, "access") != staleAccess) return true;   // another call already refreshed
                string refresh = Json.S(auth, "refresh");
                if (string.IsNullOrEmpty(refresh)) return false;
                object t;
                try
                {
                    t = await Token(Json.S(auth, "clientId"), Json.S(auth, "clientSecret"), refresh);
                }
                catch (RdException ex)
                {
                    Paths.Log("token refresh refused: " + ex.Status);
                    return false;
                }
                ApplyToken(auth, t);
                SaveAuth();
                return true;
            }
            finally
            {
                refreshLock.Release();
            }
        }

        async Task EnsureFresh()
        {
            if (!IsOAuth) return;
            long ticks;
            if (!long.TryParse(Json.S(auth, "expires"), NumberStyles.Integer, CultureInfo.InvariantCulture, out ticks)) return;
            if (DateTime.UtcNow.AddMinutes(5).Ticks < ticks) return;
            await Refresh(Json.S(auth, "access"));
        }

        // ---------- API calls ----------

        public Task<object> Get(string path)
        {
            return Send(HttpMethod.Get, apiBase + path, null, true, true);
        }

        public Task<object> Unrestrict(string link)
        {
            Dictionary<string, string> form = new Dictionary<string, string>();
            form["link"] = link;
            return Send(HttpMethod.Post, apiBase + "/rest/1.0/unrestrict/link", form, true, true);
        }

        /// <summary>
        /// Any REST call, answered as Real-Debrid answered it (status, body), for RD Wave.
        /// The sign-in is added here and refreshed when it expires; the page never sees it.
        /// </summary>
        public async Task<KeyValuePair<int, string>> Raw(string method, string path, string formBody)
        {
            if (auth == null) return new KeyValuePair<int, string>(401, "{\"error\":\"not_signed_in\",\"error_code\":8}");
            for (int attempt = 0; ; attempt++)
            {
                await EnsureFresh();
                string access = Json.S(auth, "access");
                HttpRequestMessage req = new HttpRequestMessage(new HttpMethod(method), apiBase + "/rest/1.0" + path);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", access);
                if (formBody != null) req.Content = new StringContent(formBody, Encoding.UTF8, "application/x-www-form-urlencoded");
                int status;
                string body;
                using (HttpResponseMessage resp = await http.SendAsync(req))
                {
                    status = (int)resp.StatusCode;
                    body = resp.Content == null ? "" : await resp.Content.ReadAsStringAsync();
                }
                if (status == 401 && attempt == 0 && IsOAuth && await Refresh(access)) continue;
                return new KeyValuePair<int, string>(status, body);
            }
        }

        /// <summary>Reads a paged list (/torrents or /downloads) to the end.</summary>
        public async Task<List<object>> ListAll(string path, int maxPages)
        {
            const int pageSize = 500;
            List<object> all = new List<object>();
            for (int page = 1; page <= maxPages; page++)
            {
                object r = await Get(path + "?limit=" + pageSize + "&page=" + page);
                object[] arr = r as object[];
                if (arr == null || arr.Length == 0) break;
                all.AddRange(arr);
                if (arr.Length < pageSize) break;
            }
            return all;
        }

        async Task<object> Send(HttpMethod method, string url, Dictionary<string, string> form, bool withAuth, bool allowRefresh)
        {
            if (withAuth)
            {
                if (auth == null) throw new RdException("not_signed_in", 401, 8);
                await EnsureFresh();
            }
            string access = withAuth && auth != null ? Json.S(auth, "access") : null;

            HttpRequestMessage req = new HttpRequestMessage(method, url);
            if (withAuth) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", access);
            if (form != null) req.Content = new FormUrlEncodedContent(form);

            int status;
            string body;
            using (HttpResponseMessage resp = await http.SendAsync(req))
            {
                status = (int)resp.StatusCode;
                body = resp.Content == null ? "" : await resp.Content.ReadAsStringAsync();
            }

            if (status == 401 && withAuth && allowRefresh && IsOAuth && await Refresh(access))
                return await Send(method, url, form, true, false);

            if (status < 200 || status >= 300)
            {
                string message = "http_" + status;
                int code = 0;
                try
                {
                    object err = Json.Parse(body);
                    string e = Json.S(err, "error");
                    if (!string.IsNullOrEmpty(e)) message = e;
                    code = (int)Json.L(err, "error_code");
                }
                catch { }
                throw new RdException(message, status, code);
            }

            if (string.IsNullOrWhiteSpace(body)) return null;   // 204, e.g. an empty list
            return Json.Parse(body);
        }
    }
}
