// Windows capture helper for Local Companion: the counterpart of native/Capture.swift.
// Speaks the same JSON-lines protocol on stdout and accepts the same arguments:
//   --devices | --sources | --listen DIR --microphone ID --pid PID [--exclude-pid PID] | --move-shortcuts JSON
// Microphone audio comes from WASAPI shared-mode capture; computer audio from WASAPI
// process loopback (Windows 10 2004 or later), either one application's process tree or
// everything except the companion's own processes. Nothing is captured until --listen.
// Built with the C# 5 compiler that ships with the .NET Framework (see scripts/build.cjs).
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace LocalCompanion
{
    static class Output
    {
        static readonly object gate = new object();
        static readonly Stream stdout = Console.OpenStandardOutput();
        public static void Emit(string json)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json + "\n");
            lock (gate) { stdout.Write(bytes, 0, bytes.Length); stdout.Flush(); }
        }
        public static string Quote(string value)
        {
            var b = new StringBuilder("\"");
            foreach (char c in value ?? "")
            {
                switch (c)
                {
                    case '"': b.Append("\\\""); break;
                    case '\\': b.Append("\\\\"); break;
                    case '\n': b.Append("\\n"); break;
                    case '\r': b.Append("\\r"); break;
                    case '\t': b.Append("\\t"); break;
                    default:
                        if (c < 0x20) b.AppendFormat("\\u{0:x4}", (int)c); else b.Append(c);
                        break;
                }
            }
            return b.Append('"').ToString();
        }
        public static string Number(double value) { return value.ToString("0.######", System.Globalization.CultureInfo.InvariantCulture); }
        public static void Status(string message) { Emit("{\"type\":\"status\",\"message\":" + Quote(message) + "}"); }
        public static void Error(string message) { Emit("{\"type\":\"error\",\"message\":" + Quote(message) + "}"); }
    }

    class CaptureException : Exception { public CaptureException(string message) : base(message) { } }

    // Same thresholds as the macOS Segmenter: 16 kHz mono float, 0.25 s pre-roll,
    // 0.6 s of silence ends an utterance, 8 s maximum, 0.1 s of voice required.
    class Segmenter
    {
        readonly string source, directory;
        readonly List<float> samples = new List<float>(128000);
        readonly List<float> preRoll = new List<float>(4000);
        int silent, voiced;
        double started, lastMeter;
        public Segmenter(string source, string directory) { this.source = source; this.directory = directory; }
        static double Now() { return (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds; }
        public void Append(float[] data)
        {
            if (data.Length == 0) return;
            double sum = 0; foreach (float v in data) sum += v * v;
            double rms = Math.Sqrt(sum / data.Length);
            double now = Now();
            if (now - lastMeter > 0.15) { Output.Emit("{\"type\":\"level\",\"source\":" + Output.Quote(source) + ",\"value\":" + Output.Number(Math.Min(1, rms * 8)) + "}"); lastMeter = now; }
            bool isVoice = rms > 0.004;
            if (samples.Count == 0)
            {
                if (isVoice) { samples.AddRange(preRoll); started = now - preRoll.Count / 16000.0; preRoll.Clear(); }
                else { preRoll.AddRange(data); if (preRoll.Count > 4000) preRoll.RemoveRange(0, preRoll.Count - 4000); return; }
            }
            samples.AddRange(data);
            if (isVoice) { silent = 0; voiced += data.Length; } else silent += data.Length;
            if (silent >= 9600 || samples.Count >= 128000) Flush();
        }
        public void Flush()
        {
            try
            {
                if (voiced < 1600 || samples.Count == 0) return;
                string file = Path.Combine(directory, Guid.NewGuid().ToString().ToUpperInvariant() + ".wav");
                Wav.Write(file, samples);
                Output.Emit("{\"type\":\"segment\",\"path\":" + Output.Quote(file) + ",\"source\":" + Output.Quote(source) + ",\"at\":" + Output.Number(started) + "}");
            }
            finally { samples.Clear(); silent = 0; voiced = 0; }
        }
    }

    static class Wav
    {
        public static void Write(string file, List<float> samples)
        {
            using (var stream = new FileStream(file, FileMode.CreateNew, FileAccess.Write))
            using (var w = new BinaryWriter(stream))
            {
                int bytes = samples.Count * 2;
                w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + bytes); w.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
                w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16);
                w.Write(Encoding.ASCII.GetBytes("data")); w.Write(bytes);
                foreach (float s in samples) w.Write((short)Math.Round(Math.Max(-1f, Math.Min(1f, s)) * 32767));
            }
        }
    }

    // Converts any shared-mode PCM/float layout to 16 kHz mono float, keeping resampler state between packets.
    class Converter
    {
        readonly int channels, rate, bits; readonly bool isFloat; readonly int blockAlign;
        double position; float last;
        public Converter(WaveFormat f) { channels = f.Channels; rate = f.SampleRate; bits = f.BitsPerSample; isFloat = f.IsFloat; blockAlign = f.BlockAlign; }
        public float[] Convert(IntPtr data, int frames, bool silent)
        {
            var mono = new float[frames];
            if (!silent && data != IntPtr.Zero)
            {
                var raw = new byte[frames * blockAlign];
                Marshal.Copy(data, raw, 0, raw.Length);
                int bytesPer = bits / 8;
                for (int i = 0; i < frames; i++)
                {
                    float total = 0;
                    for (int c = 0; c < channels; c++) total += Sample(raw, i * blockAlign + c * bytesPer);
                    mono[i] = total / channels;
                }
            }
            if (rate == 16000) return mono;
            // Linear interpolation; speech is band-limited well below the 8 kHz output Nyquist.
            // position indexes this packet; -1 is the last sample of the previous packet.
            double step = rate / 16000.0;
            var output = new List<float>((int)(frames / step) + 2);
            while (position + 1 < frames)
            {
                int index = (int)Math.Floor(position); double frac = position - index;
                float a = index < 0 ? last : mono[index], b = mono[index + 1];
                output.Add((float)(a + (b - a) * frac));
                position += step;
            }
            if (frames > 0) { position -= frames; last = mono[frames - 1]; }
            return output.ToArray();
        }
        float Sample(byte[] raw, int offset)
        {
            if (isFloat) return bits == 64 ? (float)BitConverter.ToDouble(raw, offset) : BitConverter.ToSingle(raw, offset);
            switch (bits)
            {
                case 8: return (raw[offset] - 128) / 128f;
                case 16: return BitConverter.ToInt16(raw, offset) / 32768f;
                case 24: return ((raw[offset] << 8 | raw[offset + 1] << 16 | raw[offset + 2] << 24) >> 8) / 8388608f;
                case 32: return BitConverter.ToInt32(raw, offset) / 2147483648f;
            }
            throw new CaptureException("Unsupported captured audio format. Choose another microphone and retry Listen.");
        }
    }

    class WaveFormat
    {
        public int Channels, SampleRate, BitsPerSample, BlockAlign; public bool IsFloat;
        public static WaveFormat Read(IntPtr p)
        {
            var f = new WaveFormat();
            int tag = (ushort)Marshal.ReadInt16(p, 0);
            f.Channels = (ushort)Marshal.ReadInt16(p, 2);
            f.SampleRate = Marshal.ReadInt32(p, 4);
            f.BlockAlign = (ushort)Marshal.ReadInt16(p, 12);
            f.BitsPerSample = (ushort)Marshal.ReadInt16(p, 14);
            if (tag == 0xFFFE) tag = Marshal.ReadInt32(p, 24); // WAVEFORMATEXTENSIBLE SubFormat Data1
            if (tag != 1 && tag != 3) throw new CaptureException("Unsupported captured audio format. Choose another microphone and retry Listen.");
            f.IsFloat = tag == 3;
            if (f.Channels < 1 || f.BlockAlign < f.Channels * f.BitsPerSample / 8) throw new CaptureException("Unsupported captured audio format. Choose another microphone and retry Listen.");
            return f;
        }
        public static IntPtr Allocate(int rate, int channels, int bits, bool isFloat)
        {
            IntPtr p = Marshal.AllocCoTaskMem(18);
            short align = (short)(channels * bits / 8);
            Marshal.WriteInt16(p, 0, (short)(isFloat ? 3 : 1)); Marshal.WriteInt16(p, 2, (short)channels);
            Marshal.WriteInt32(p, 4, rate); Marshal.WriteInt32(p, 8, rate * align); Marshal.WriteInt16(p, 12, align);
            Marshal.WriteInt16(p, 14, (short)bits); Marshal.WriteInt16(p, 16, 0);
            return p;
        }
    }

    // One WASAPI capture stream feeding the shared processing queue.
    class AudioStream
    {
        public readonly string Source; readonly IAudioClient client; readonly IAudioCaptureClient capture; readonly Converter converter;
        readonly Capture owner; readonly AutoResetEvent ready = new AutoResetEvent(false); Thread thread; volatile bool running;
        public AudioStream(string source, IAudioClient client, WaveFormat format, Capture owner)
        {
            Source = source; this.client = client; this.owner = owner; converter = new Converter(format);
            client.SetEventHandle(ready.SafeWaitHandle.DangerousGetHandle());
            object service; Guid iid = typeof(IAudioCaptureClient).GUID;
            Com.Check(client.GetService(ref iid, out service), "Open " + source.ToLowerInvariant() + " audio");
            capture = (IAudioCaptureClient)service;
        }
        public void Start()
        {
            Com.Check(client.Start(), "Start " + Source.ToLowerInvariant() + " audio");
            running = true;
            thread = new Thread(Run) { IsBackground = true, Name = Source };
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
        }
        void Run()
        {
            try
            {
                while (running)
                {
                    ready.WaitOne(100);
                    while (running)
                    {
                        uint packet; Checked(capture.GetNextPacketSize(out packet));
                        if (packet == 0) break;
                        IntPtr data; uint frames, flags; ulong devicePosition, qpc;
                        Checked(capture.GetBuffer(out data, out frames, out flags, out devicePosition, out qpc));
                        float[] converted;
                        try { converted = converter.Convert(data, (int)frames, (flags & 2) != 0); } // AUDCLNT_BUFFERFLAGS_SILENT
                        finally { capture.ReleaseBuffer(frames); }
                        owner.Enqueue(Source, converted);
                    }
                }
            }
            catch (Exception e) { if (running) owner.Fail(e.Message); }
        }
        void Checked(int hr)
        {
            if (hr == Com.DeviceInvalidated) throw new CaptureException(Source == "Me" ? "Microphone capture stopped. Check your audio device and restart Listen." : "The audio output device changed. Restart Listen.");
            Com.Check(hr, Source == "Me" ? "Microphone capture" : "Computer audio capture");
        }
        public void Stop()
        {
            running = false;
            if (thread != null) thread.Join(1000);
            try { client.Stop(); } catch { }
        }
    }

    class Capture
    {
        readonly string directory;
        readonly Dictionary<string, Segmenter> segmenters = new Dictionary<string, Segmenter>();
        readonly BlockingCollection<Action> queue = new BlockingCollection<Action>(400);
        readonly List<AudioStream> streams = new List<AudioStream>();
        Thread worker; int failed; string backend = "wasapi-process-loopback", microphoneWarning;
        public Capture(string directory)
        {
            this.directory = directory;
            segmenters["Me"] = new Segmenter("Me", directory);
            segmenters["Computer"] = new Segmenter("Computer", directory);
        }
        public void Start(string microphone, int pid, int excludePid)
        {
            worker = new Thread(() => { foreach (var job in queue.GetConsumingEnumerable()) { try { job(); } catch (Exception e) { Fail(e.Message); } } }) { IsBackground = true, Name = "Segmenter" };
            worker.Start();
            Output.Status("Starting microphone and audio-only computer capture…");
            try
            {
                streams.Add(Computer(pid, excludePid));
                streams.Add(Microphone(microphone));
                foreach (var s in streams) s.Start();
                Output.Emit("{\"type\":\"started\",\"backend\":" + Output.Quote(backend) + "}");
                if (microphoneWarning != null) Output.Emit("{\"type\":\"warning\",\"message\":" + Output.Quote(microphoneWarning) + "}");
            }
            catch { Stop(); throw; }
        }
        public void Enqueue(string source, float[] data)
        {
            var segmenter = segmenters[source];
            // Bound queued PCM; never write files or call the network on a capture thread.
            if (!queue.TryAdd(() => segmenter.Append(data))) Fail("Audio processing cannot keep up. Pause and restart listening.");
        }
        public void Fail(string message) { if (Interlocked.Exchange(ref failed, 1) == 0) Output.Error(message); }
        public void Flush()
        {
            var done = new ManualResetEventSlim(false);
            try { queue.Add(() => { foreach (var s in segmenters.Values) s.Flush(); done.Set(); }); } catch (InvalidOperationException) { return; }
            done.Wait(5000);
        }
        public void Stop()
        {
            foreach (var s in streams) s.Stop();
            streams.Clear();
            if (worker != null && !queue.IsAddingCompleted) { Flush(); queue.CompleteAdding(); worker.Join(5000); }
        }

        AudioStream Microphone(string id)
        {
            IMMDevice device = null;
            var devices = Devices.Enumerator();
            if (!string.IsNullOrEmpty(id))
            {
                if (devices.GetDevice(id, out device) != 0 || Devices.State(device) != 1)
                {
                    device = null;
                    IMMDevice fallback;
                    if (devices.GetDefaultAudioEndpoint(1, 0, out fallback) == 0) { device = fallback; Output.Status("Selected microphone disconnected; using " + Devices.Name(device) + "."); }
                }
            }
            else devices.GetDefaultAudioEndpoint(1, 0, out device);
            if (device == null) throw new CaptureException("The selected microphone is unavailable. Choose the system default microphone in Settings.");
            microphoneWarning = Devices.Silenced(device);
            object activated; Guid iid = typeof(IAudioClient).GUID;
            int hr = device.Activate(ref iid, 23, IntPtr.Zero, out activated);
            if (hr == unchecked((int)0x80070005)) throw new CaptureException(Devices.MicrophoneDenied);
            Com.Check(hr, "Open the microphone");
            var client = (IAudioClient)activated;
            // Ask the audio engine for 16 kHz mono float; fall back to the device mix format.
            IntPtr wanted = WaveFormat.Allocate(16000, 1, 32, true);
            try
            {
                hr = client.Initialize(0, Com.EventCallback | Com.AutoConvert | Com.SrcQuality, 1000000, 0, wanted, IntPtr.Zero);
                if (hr == 0) return new AudioStream("Me", client, WaveFormat.Read(wanted), this);
            }
            finally { Marshal.FreeCoTaskMem(wanted); }
            if (hr == unchecked((int)0x80070005)) throw new CaptureException(Devices.MicrophoneDenied);
            Marshal.ReleaseComObject(client);
            Com.Check(device.Activate(ref iid, 23, IntPtr.Zero, out activated), "Open the microphone");
            client = (IAudioClient)activated;
            IntPtr mix; Com.Check(client.GetMixFormat(out mix), "Read the microphone format");
            try
            {
                hr = client.Initialize(0, Com.EventCallback, 1000000, 0, mix, IntPtr.Zero);
                if (hr == unchecked((int)0x80070005)) throw new CaptureException(Devices.MicrophoneDenied);
                Com.Check(hr, "Start the microphone");
                return new AudioStream("Me", client, WaveFormat.Read(mix), this);
            }
            finally { Marshal.FreeCoTaskMem(mix); }
        }

        AudioStream Computer(int pid, int excludePid)
        {
            if (pid > 0)
            {
                try { Process.GetProcessById(pid).Dispose(); }
                catch { throw new CaptureException("The selected audio process is no longer available. Refresh the audio application list or select All applications."); }
            }
            IAudioClient client;
            try { client = Loopback.Activate(pid > 0 ? pid : excludePid, pid > 0); }
            catch (Exception e)
            {
                if (pid > 0) throw new CaptureException("Could not capture the selected application's audio (" + e.Message + "). Select All applications or update Windows.");
                if (Environment.GetEnvironmentVariable("COMPANION_CAPTURE_DEBUG") == "1") Output.Status("Process loopback unavailable: " + e);
                return EndpointLoopback();
            }
            IntPtr format = WaveFormat.Allocate(16000, 1, 16, false);
            try
            {
                Com.Check(client.Initialize(0, 0x00020000 | Com.EventCallback | Com.AutoConvert | Com.SrcQuality, 1000000, 0, format, IntPtr.Zero), "Start computer audio capture");
                return new AudioStream("Computer", client, WaveFormat.Read(format), this);
            }
            catch (Exception e) { if (pid > 0) throw; if (Environment.GetEnvironmentVariable("COMPANION_CAPTURE_DEBUG") == "1") Output.Status("Process loopback failed to start: " + e.Message); return EndpointLoopback(); }
            finally { Marshal.FreeCoTaskMem(format); }
        }

        // Older Windows without process loopback: capture the default output device instead.
        AudioStream EndpointLoopback()
        {
            IMMDevice device;
            Com.Check(Devices.Enumerator().GetDefaultAudioEndpoint(0, 0, out device), "Find the audio output device");
            object activated; Guid iid = typeof(IAudioClient).GUID;
            Com.Check(device.Activate(ref iid, 23, IntPtr.Zero, out activated), "Open computer audio");
            var client = (IAudioClient)activated;
            IntPtr mix; Com.Check(client.GetMixFormat(out mix), "Read the computer audio format");
            try
            {
                Com.Check(client.Initialize(0, Com.Loopback | Com.EventCallback, 1000000, 0, mix, IntPtr.Zero), "Start computer audio capture");
                backend = "wasapi-endpoint-loopback";
                return new AudioStream("Computer", client, WaveFormat.Read(mix), this);
            }
            finally { Marshal.FreeCoTaskMem(mix); }
        }
    }

    static class Loopback
    {
        [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
        static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, IntPtr parameters, IActivateAudioInterfaceCompletionHandler handler, out IActivateAudioInterfaceAsyncOperation operation);

        class Handler : IActivateAudioInterfaceCompletionHandler, IAgileObject
        {
            public readonly ManualResetEvent Done = new ManualResetEvent(false);
            public int Result = -1; public object Client;
            public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation operation)
            {
                try { int hr; object client; operation.GetActivateResult(out hr, out client); Result = hr; Client = client; }
                catch (Exception e) { Result = Marshal.GetHRForException(e); }
                finally { Done.Set(); }
            }
        }

        // include=true captures only the process tree of pid; false captures everything except it.
        public static IAudioClient Activate(int pid, bool include)
        {
            IntPtr parameters = Marshal.AllocCoTaskMem(12), variant = Marshal.AllocCoTaskMem(24);
            try
            {
                Marshal.WriteInt32(parameters, 0, 1); // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
                Marshal.WriteInt32(parameters, 4, pid);
                Marshal.WriteInt32(parameters, 8, include ? 0 : 1); // PROCESS_LOOPBACK_MODE_INCLUDE/EXCLUDE_TARGET_PROCESS_TREE
                for (int i = 0; i < 24; i += 4) Marshal.WriteInt32(variant, i, 0);
                Marshal.WriteInt16(variant, 0, 65); // VT_BLOB
                Marshal.WriteInt32(variant, 8, 12);
                Marshal.WriteIntPtr(variant, 8 + IntPtr.Size, parameters);
                var handler = new Handler();
                IActivateAudioInterfaceAsyncOperation operation;
                ActivateAudioInterfaceAsync("VAD\\Process_Loopback", typeof(IAudioClient).GUID, variant, handler, out operation);
                if (!handler.Done.WaitOne(5000)) throw new CaptureException("timed out");
                Com.Check(handler.Result, "Activate process loopback");
                return (IAudioClient)handler.Client;
            }
            finally { Marshal.FreeCoTaskMem(parameters); Marshal.FreeCoTaskMem(variant); }
        }
    }

    static class Devices
    {
        public const string MicrophoneDenied = "Allow microphone access in Windows Settings → Privacy & security → Microphone (including “Let desktop apps access your microphone”), then retry Listen.";
        public static IMMDeviceEnumerator Enumerator() { return (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"))); }
        public static int State(IMMDevice device) { uint state; return device != null && device.GetState(out state) == 0 ? (int)state : 0; }
        public static string Id(IMMDevice device) { string id; return device.GetId(out id) == 0 ? id : ""; }
        public static string Name(IMMDevice device)
        {
            IPropertyStore store;
            if (device.OpenPropertyStore(0, out store) != 0) return "Microphone";
            var key = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
            PropVariant value;
            if (store.GetValue(ref key, out value) != 0) return "Microphone";
            string name = value.vt == 31 ? Marshal.PtrToStringUni(value.pointer) : "Microphone";
            PropVariantClear(ref value);
            return name;
        }
        [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
        // A microphone muted or at 0% in Windows gives every app silence, so say so instead of listening to nothing.
        public static string Silenced(IMMDevice device)
        {
            try
            {
                object activated; Guid iid = typeof(IAudioEndpointVolume).GUID;
                if (device.Activate(ref iid, 23, IntPtr.Zero, out activated) != 0) return null;
                var volume = (IAudioEndpointVolume)activated;
                bool muted; float level;
                if (volume.GetMute(out muted) == 0 && muted) return Name(device) + " is muted in Windows, so your voice isn't heard. Unmute it in Settings → System → Sound → Input (or on the headset), or choose another microphone in Dashboard → Settings.";
                if (volume.GetMasterVolumeLevelScalar(out level) == 0 && level < 0.01f) return Name(device) + " is at 0% volume in Windows, so your voice isn't heard. Raise it in Settings → System → Sound → Input, or choose another microphone in Dashboard → Settings.";
            }
            catch { }
            return null;
        }
        public static List<IMMDevice> Active(int flow)
        {
            var list = new List<IMMDevice>();
            IMMDeviceCollection collection;
            if (Enumerator().EnumAudioEndpoints(flow, 1, out collection) != 0) return list;
            uint count; collection.GetCount(out count);
            for (uint i = 0; i < count; i++) { IMMDevice device; if (collection.Item(i, out device) == 0) list.Add(device); }
            return list;
        }
        public static string Microphones()
        {
            var items = new List<string>();
            // "default" marks the microphone Windows uses when the companion is set to its default.
            IMMDevice preferred; string defaultId = Enumerator().GetDefaultAudioEndpoint(1, 0, out preferred) == 0 ? Id(preferred) : "";
            foreach (var d in Active(1)) items.Add("{\"id\":" + Output.Quote(Id(d)) + ",\"name\":" + Output.Quote(Name(d)) + ",\"default\":" + (Id(d) == defaultId ? "true" : "false") + "}");
            return "{\"microphones\":[" + string.Join(",", items) + "]}";
        }
        // Applications with an audio session on any output device, like the Core Audio process list on macOS.
        public static string Applications()
        {
            var seen = new Dictionary<int, string>();
            int own = Process.GetCurrentProcess().Id;
            foreach (var device in Active(0))
            {
                object activated; Guid iid = typeof(IAudioSessionManager2).GUID;
                if (device.Activate(ref iid, 23, IntPtr.Zero, out activated) != 0) continue;
                IAudioSessionEnumerator sessions;
                if (((IAudioSessionManager2)activated).GetSessionEnumerator(out sessions) != 0) continue;
                int count; sessions.GetCount(out count);
                for (int i = 0; i < count; i++)
                {
                    IAudioSessionControl2 session; uint pid;
                    if (sessions.GetSession(i, out session) != 0 || session.GetProcessId(out pid) != 0 || pid == 0 || pid == own || seen.ContainsKey((int)pid)) continue;
                    try
                    {
                        using (var process = Process.GetProcessById((int)pid))
                        {
                            string name = process.ProcessName;
                            try { if (!string.IsNullOrEmpty(process.MainModule.FileVersionInfo.FileDescription)) name = process.MainModule.FileVersionInfo.FileDescription; } catch { }
                            if (name.IndexOf("Local Companion", StringComparison.OrdinalIgnoreCase) < 0) seen[(int)pid] = name;
                        }
                    }
                    catch { }
                }
            }
            var items = new List<string>();
            foreach (var pair in seen) items.Add("{\"pid\":" + pair.Key + ",\"name\":" + Output.Quote(pair.Value) + "}");
            return "{\"applications\":[" + string.Join(",", items) + "]}";
        }
    }

    // Hold-to-move shortcuts. The bindings use the macOS key and modifier codes from
    // src/window-movement.cjs; RegisterHotKey reports the press and the key state is
    // polled for the release, which Windows does not report for hot keys.
    static class MovementShortcuts
    {
        [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
        [DllImport("user32.dll")] static extern int GetMessage(out Msg msg, IntPtr hwnd, uint min, uint max);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [StructLayout(LayoutKind.Sequential)] struct Msg { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int x, y; }
        class Binding { public string Direction; public uint Key, Modifiers; }
        static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
        static bool Held(Binding b)
        {
            if (!Down((int)b.Key)) return false;
            if ((b.Modifiers & 2) != 0 && !Down(0x11)) return false;
            if ((b.Modifiers & 1) != 0 && !Down(0x12)) return false;
            if ((b.Modifiers & 4) != 0 && !Down(0x10)) return false;
            if ((b.Modifiers & 8) != 0 && !Down(0x5B) && !Down(0x5C)) return false;
            return true;
        }
        public static void Run(string json)
        {
            var vk = new Dictionary<int, uint> { { 123, 0x25 }, { 124, 0x27 }, { 125, 0x28 }, { 126, 0x26 } };
            var bindings = new List<Binding>();
            foreach (Match m in Regex.Matches(json, "\\{[^}]*\\}"))
            {
                string direction = Regex.Match(m.Value, "\"direction\"\\s*:\\s*\"(\\w+)\"").Groups[1].Value;
                int key, flags;
                int.TryParse(Regex.Match(m.Value, "\"key\"\\s*:\\s*(\\d+)").Groups[1].Value, out key);
                int.TryParse(Regex.Match(m.Value, "\"modifiers\"\\s*:\\s*(\\d+)").Groups[1].Value, out flags);
                if (!vk.ContainsKey(key) || Array.IndexOf(new[] { "Up", "Down", "Left", "Right" }, direction) < 0) continue;
                uint modifiers = ((flags & 256) != 0 ? 8u : 0) | ((flags & 512) != 0 ? 4u : 0) | ((flags & 2048) != 0 ? 1u : 0) | ((flags & 4096) != 0 ? 2u : 0);
                bindings.Add(new Binding { Direction = direction, Key = vk[key], Modifiers = modifiers });
            }
            var held = new HashSet<Binding>();
            object gate = new object();
            for (int i = 0; i < bindings.Count; i++)
                if (!RegisterHotKey(IntPtr.Zero, i + 1, bindings[i].Modifiers | 0x4000, bindings[i].Key)) // MOD_NOREPEAT
                    throw new CaptureException("Movement shortcut for " + bindings[i].Direction + " is unavailable. Choose another combination.");
            new Thread(() => { while (Console.In.ReadLine() != null) { } Environment.Exit(0); }) { IsBackground = true }.Start();
            new Thread(() =>
            {
                while (true)
                {
                    Thread.Sleep(15);
                    lock (gate)
                        foreach (var b in new List<Binding>(held))
                            if (!Held(b)) { held.Remove(b); Output.Emit("{\"type\":\"release\",\"direction\":" + Output.Quote(b.Direction) + "}"); }
                }
            }) { IsBackground = true }.Start();
            Output.Emit("{\"type\":\"ready\"}");
            Msg msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                if (msg.message != 0x0312) continue; // WM_HOTKEY
                int index = msg.wParam.ToInt32() - 1;
                if (index < 0 || index >= bindings.Count) continue;
                lock (gate) if (held.Add(bindings[index])) Output.Emit("{\"type\":\"press\",\"direction\":" + Output.Quote(bindings[index].Direction) + "}");
            }
        }
    }

    static class Com
    {
        public const uint Loopback = 0x00020000, EventCallback = 0x00040000, AutoConvert = 0x80000000, SrcQuality = 0x08000000;
        public const int DeviceInvalidated = unchecked((int)0x88890004), AccessDenied = unchecked((int)0x80070005);
        public static void Check(int hr, string operation)
        {
            if (hr >= 0) return;
            if (hr == unchecked((int)0x80070005)) throw new CaptureException(operation + " was blocked by Windows privacy settings.");
            throw new CaptureException(operation + " failed (WASAPI 0x" + hr.ToString("X8") + ").");
        }
    }

    static class Program
    {
        static string Value(string[] args, string name) { int i = Array.IndexOf(args, name); return i >= 0 && i + 1 < args.Length ? args[i + 1] : ""; }
        [MTAThread]
        static int Main(string[] args)
        {
            try
            {
                if (Array.IndexOf(args, "--move-shortcuts") >= 0) { MovementShortcuts.Run(Value(args, "--move-shortcuts")); return 0; }
                if (Array.IndexOf(args, "--devices") >= 0) { Output.Emit(Devices.Microphones()); return 0; }
                if (Array.IndexOf(args, "--sources") >= 0) { Output.Emit(Devices.Applications()); return 0; }
                string directory = Value(args, "--listen");
                if (directory == "") throw new CaptureException("Expected --listen DIRECTORY, --sources, or --devices.");
                Directory.CreateDirectory(directory);
                int pid, excludePid;
                int.TryParse(Value(args, "--pid"), out pid);
                if (!int.TryParse(Value(args, "--exclude-pid"), out excludePid)) excludePid = Process.GetCurrentProcess().Id;
                var capture = new Capture(directory);
                capture.Start(Value(args, "--microphone"), pid, excludePid);
                string command;
                while ((command = Console.In.ReadLine()) != null)
                {
                    if (command.StartsWith("flush:")) { capture.Flush(); Output.Emit("{\"type\":\"flushed\",\"id\":" + Output.Quote(command.Substring(6)) + "}"); }
                    else break;
                }
                capture.Stop();
                return 0;
            }
            catch (Exception e) { Output.Error(e is CaptureException || e is COMException ? e.Message : e.ToString()); return 1; }
        }
    }

    // ---- COM declarations (Windows Core Audio) ----
    [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid fmtid; public int pid; }
    [StructLayout(LayoutKind.Sequential)] struct PropVariant { public ushort vt; ushort r1, r2, r3; public IntPtr pointer; IntPtr extra; }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint stateMask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int Item(uint index, out IMMDevice device);
    }
    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioEndpointVolume
    {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int GetChannelCount(out uint count);
        [PreserveSig] int SetMasterVolumeLevel(float level, ref Guid context);
        [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
        [PreserveSig] int GetMasterVolumeLevel(out float level);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
        [PreserveSig] int SetChannelVolumeLevel(uint channel, float level, ref Guid context);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
        [PreserveSig] int GetChannelVolumeLevel(uint channel, out float level);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
        [PreserveSig] int SetMute(bool mute, ref Guid context);
        [PreserveSig] int GetMute(out bool mute);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out uint state);
    }
    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }
    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }
    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceCompletionHandler { void ActivateCompleted(IActivateAudioInterfaceAsyncOperation operation); }
    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceAsyncOperation { void GetActivateResult(out int result, [MarshalAs(UnmanagedType.IUnknown)] out object activated); }
    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }
    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr sessionGuid, uint flags, out IntPtr control);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr sessionGuid, uint flags, out IntPtr volume);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
    }
    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
    }
    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int GetDisplayName(out IntPtr name);
        [PreserveSig] int SetDisplayName(IntPtr name, IntPtr context);
        [PreserveSig] int GetIconPath(out IntPtr path);
        [PreserveSig] int SetIconPath(IntPtr path, IntPtr context);
        [PreserveSig] int GetGroupingParam(out Guid grouping);
        [PreserveSig] int SetGroupingParam(IntPtr grouping, IntPtr context);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int GetSessionIdentifier(out IntPtr id);
        [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint pid);
    }
}
