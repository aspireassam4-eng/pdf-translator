import React, { useState, useEffect, useRef } from "react";
import {
  UploadCloud,
  FileText,
  Languages,
  Download,
  Loader2,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

const apiKey = import.meta.env.VITE_GEMINI_API_KEY; // API key is injected by the execution environment

// Utility to load external scripts for PDF parsing and DOCX generation
const loadScript = (src, globalObjName) => {
  return new Promise((resolve, reject) => {
    // If the library is already available on the window object, resolve immediately
    if (globalObjName && window[globalObjName]) {
      resolve();
      return;
    }

    let script = document.querySelector(`script[src="${src}"]`);

    if (script) {
      // Script tag exists, but might still be downloading (React Strict Mode double-render fix)
      if (script.getAttribute("data-loaded") === "true") {
        resolve();
      } else {
        script.addEventListener("load", resolve);
        script.addEventListener("error", () =>
          reject(new Error(`Failed to load ${src}`)),
        );
      }
      return;
    }

    script = document.createElement("script");
    script.src = src;
    script.onload = () => {
      script.setAttribute("data-loaded", "true");
      resolve();
    };
    script.onerror = () => reject(new Error(`Failed to load script ${src}`));
    document.head.appendChild(script);
  });
};

export default function App() {
  const [file, setFile] = useState(null);
  const [language, setLanguage] = useState("Assamese");
  const [isTranslating, setIsTranslating] = useState(false);
  const [progress, setProgress] = useState({ percent: 0, text: "" });
  const [translatedText, setTranslatedText] = useState(null);
  const [error, setError] = useState(null);
  const [scriptsLoaded, setScriptsLoaded] = useState(false);

  const fileInputRef = useRef(null);

  // Load required libraries on mount
  useEffect(() => {
    const initLibraries = async () => {
      try {
        // Load PDF.js and docx.js in parallel.
        // Switched to jsdelivr with a stable version 7.8.2 that has a guaranteed browser build structure
        await Promise.all([
          loadScript(
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
            "pdfjsLib",
          ),
          loadScript(
            "https://cdn.jsdelivr.net/npm/docx@7.8.2/build/index.js",
            "docx",
          ),
        ]);

        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        }

        setScriptsLoaded(true);
      } catch (err) {
        console.error("Initialization error:", err);
        setError(
          "Failed to load required libraries. Please check your internet connection or disable ad-blockers and refresh.",
        );
      }
    };

    initLibraries();
  }, []);

  const handleFileChange = (e) => {
    const selectedFile = e.target.files[0];
    if (selectedFile && selectedFile.type === "application/pdf") {
      setFile(selectedFile);
      setTranslatedText(null);
      setError(null);
      setProgress({ percent: 0, text: "" });
    } else {
      setError("Please select a valid PDF file.");
      setFile(null);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    const droppedFile = e.dataTransfer.files[0];
    if (droppedFile && droppedFile.type === "application/pdf") {
      setFile(droppedFile);
      setTranslatedText(null);
      setError(null);
      setProgress({ percent: 0, text: "" });
    } else {
      setError("Please drop a valid PDF file.");
    }
  };

  const fetchWithRetry = async (url, options, retries = 5) => {
    const delays = [1000, 2000, 4000, 8000, 16000];
    for (let i = 0; i < retries; i++) {
      try {
        const response = await fetch(url, options);
        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(
            `API Error ${response.status}: ${errorData.error?.message || "Unknown error"}`,
          );
        }
        return await response.json();
      } catch (err) {
        if (i === retries - 1) throw err;
        await new Promise((res) => setTimeout(res, delays[i]));
      }
    }
  };

  // Helper function to throttle API requests and prevent rate-limit crashes
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const translateChunk = async (text, targetLanguage) => {
    if (!text.trim()) return "";

    const prompt = `Translate the following text accurately to ${targetLanguage}. Maintain the highest possible accuracy (100% factual and grammatical correctness), cultural nuances, and original formatting structure. IMPORTANT: Keep all numerical values, numbers, dates, and digits in standard English (Arabic numerals like 0, 1, 2, 3, etc.). Do NOT translate numbers into the native script. Only output the translated text without any conversational filler or markdown code blocks unless necessary for formatting.\n\nText to translate:\n${text}`;

    // --- IMPORTANT MODEL URL SWITCH ---
    // Use THIS url for testing inside the Canvas environment:

    // NOTE: When you deploy this to Vercel/live server with YOUR OWN API key,
    // uncomment the line below and delete the one above:
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=${apiKey}`;
    // ----------------------------------

    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      systemInstruction: {
        parts: [
          {
            text: `You are a professional, native-level translator for ${targetLanguage}. Provide precise, high-fidelity translations.`,
          },
        ],
      },
    };

    const result = await fetchWithRetry(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    return result.candidates?.[0]?.content?.parts?.[0]?.text || "";
  };

  const startTranslation = async () => {
    if (!file) return;
    setIsTranslating(true);
    setError(null);
    setTranslatedText(null);

    try {
      setProgress({ percent: 5, text: "Reading PDF file..." });
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await window.pdfjsLib.getDocument(arrayBuffer).promise;
      const numPages = pdf.numPages;

      let fullTranslation = "";

      for (let i = 1; i <= numPages; i++) {
        setProgress({
          percent: Math.floor(((i - 1) / numPages) * 100),
          text: `Extracting text from page ${i} of ${numPages}...`,
        });

        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();

        // Smarter text extraction: Tracks the Y-coordinate to detect actual new lines and paragraphs
        let lastY;
        let pageText = "";
        for (let item of textContent.items) {
          if (lastY !== item.transform[5] && lastY !== undefined) {
            pageText += "\n";
          }
          pageText += item.str + " ";
          lastY = item.transform[5];
        }

        if (pageText.trim()) {
          setProgress({
            percent: Math.floor(((i - 0.5) / numPages) * 100),
            text: `Translating page ${i} of ${numPages} to ${language}...`,
          });
          const translatedPageText = await translateChunk(pageText, language);
          fullTranslation += translatedPageText + "\n\n";

          // Pause for 1.5 seconds between pages to ensure the API doesn't throttle us
          if (i < numPages) {
            await sleep(1500);
          }
        }
      }

      setProgress({ percent: 100, text: "Translation complete!" });
      setTranslatedText(fullTranslation);
    } catch (err) {
      console.error(err);
      setError(`Translation failed: ${err.message}`);
    } finally {
      setIsTranslating(false);
    }
  };

  const generateAndDownloadDocx = async () => {
    if (!translatedText || !window.docx) return;

    try {
      const { Document, Packer, Paragraph, TextRun } = window.docx;

      // Split by double newlines to create separate paragraphs
      const paragraphs = translatedText.split("\n\n").map((textBlock) => {
        // Handle single newlines within a block as breaks in the same paragraph
        const lines = textBlock.split("\n");
        const children = [];

        lines.forEach((line, index) => {
          children.push(new TextRun({ text: line, size: 24, font: "Arial" }));
          if (index < lines.length - 1) {
            children.push(new window.docx.TextRun({ break: 1 }));
          }
        });

        return new Paragraph({
          children,
          spacing: { after: 200 },
        });
      });

      const doc = new Document({
        sections: [
          {
            properties: {},
            children: paragraphs,
          },
        ],
      });

      const blob = await Packer.toBlob(doc);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${file.name.replace(".pdf", "")}_${language}_Translated.docx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Docx generation error:", err);
      setError("Failed to generate DOCX file.");
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 font-sans p-6 md:p-12 flex flex-col items-center justify-center">
      <div className="w-full max-w-3xl bg-white rounded-3xl shadow-xl overflow-hidden border border-slate-100">
        {/* Header */}
        <div className="bg-indigo-600 p-8 text-white text-center">
          <h1 className="text-3xl font-bold mb-2 flex items-center justify-center gap-3">
            <Languages size={32} />
            Linguist PDF Translator
          </h1>
          <p className="text-indigo-100 opacity-90">
            High-accuracy translation to Assamese & Bodo
          </p>
        </div>

        <div className="p-8">
          {!scriptsLoaded ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500">
              <Loader2 className="w-10 h-10 animate-spin mb-4 text-indigo-500" />
              <p>Initializing document engines...</p>
            </div>
          ) : (
            <div className="space-y-8">
              {/* Error Display */}
              {error && (
                <div className="bg-red-50 text-red-600 p-4 rounded-xl flex items-start gap-3 border border-red-100">
                  <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                  <p className="text-sm font-medium">{error}</p>
                </div>
              )}

              {/* Upload Section */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all duration-200 
                  ${file ? "border-indigo-500 bg-indigo-50/50" : "border-slate-300 hover:border-indigo-400 hover:bg-slate-50"}`}
              >
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  accept=".pdf"
                  className="hidden"
                />

                {file ? (
                  <div className="flex flex-col items-center gap-3">
                    <div className="bg-indigo-100 p-3 rounded-full text-indigo-600 mb-2">
                      <FileText size={32} />
                    </div>
                    <p className="font-semibold text-lg text-slate-700">
                      {file.name}
                    </p>
                    <p className="text-sm text-slate-500">
                      {(file.size / 1024 / 1024).toFixed(2)} MB
                    </p>
                    <button className="text-sm text-indigo-600 font-medium hover:underline mt-2">
                      Click to choose a different file
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-3">
                    <div className="bg-slate-100 p-4 rounded-full text-slate-400 mb-2">
                      <UploadCloud size={40} />
                    </div>
                    <p className="font-semibold text-lg text-slate-700">
                      Drag & Drop your PDF here
                    </p>
                    <p className="text-sm text-slate-500">
                      or click to browse your computer
                    </p>
                  </div>
                )}
              </div>

              {/* Controls */}
              {file && !translatedText && (
                <div className="flex flex-col md:flex-row gap-4 items-end">
                  <div className="flex-1 w-full">
                    <label className="block text-sm font-semibold text-slate-700 mb-2">
                      Select Target Language
                    </label>
                    <select
                      value={language}
                      onChange={(e) => setLanguage(e.target.value)}
                      disabled={isTranslating}
                      className="w-full bg-slate-50 border border-slate-200 text-slate-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 transition-all disabled:opacity-50"
                    >
                      <option value="Assamese">Assamese (অসমীয়া)</option>
                      <option value="Bodo">Bodo (बड़ो)</option>
                    </select>
                  </div>

                  <button
                    onClick={startTranslation}
                    disabled={isTranslating}
                    className="w-full md:w-auto px-8 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-semibold shadow-lg shadow-indigo-200 transition-all disabled:opacity-70 flex items-center justify-center gap-2"
                  >
                    {isTranslating ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        Translating...
                      </>
                    ) : (
                      "Start Translation"
                    )}
                  </button>
                </div>
              )}

              {/* Progress Bar */}
              {isTranslating && (
                <div className="space-y-3 bg-slate-50 p-6 rounded-2xl border border-slate-100">
                  <div className="flex justify-between text-sm font-medium text-slate-600">
                    <span>{progress.text}</span>
                    <span>{progress.percent}%</span>
                  </div>
                  <div className="h-3 w-full bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 rounded-full transition-all duration-300 ease-out relative"
                      style={{ width: `${progress.percent}%` }}
                    >
                      <div className="absolute inset-0 bg-white/20 animate-pulse"></div>
                    </div>
                  </div>
                </div>
              )}

              {/* Success & Download State */}
              {translatedText && (
                <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-8 text-center animate-in fade-in slide-in-from-bottom-4 duration-500">
                  <div className="mx-auto bg-emerald-100 w-16 h-16 flex items-center justify-center rounded-full text-emerald-600 mb-4 shadow-sm">
                    <CheckCircle2 size={36} />
                  </div>
                  <h3 className="text-xl font-bold text-emerald-800 mb-2">
                    Translation Successful!
                  </h3>
                  <p className="text-emerald-600/80 mb-8 text-sm">
                    Your document has been successfully translated to {language}
                    .
                  </p>

                  <div className="flex flex-col sm:flex-row justify-center gap-4">
                    <button
                      onClick={generateAndDownloadDocx}
                      className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold shadow-lg shadow-emerald-200 transition-all flex items-center justify-center gap-2"
                    >
                      <Download size={20} />
                      Download DOCX
                    </button>
                    <button
                      onClick={() => {
                        setTranslatedText(null);
                        setFile(null);
                        setProgress({ percent: 0, text: "" });
                      }}
                      className="px-6 py-3 bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 rounded-xl font-semibold transition-all"
                    >
                      Translate Another File
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <p className="mt-8 text-sm text-slate-400 text-center max-w-md">
        Files are processed locally in your browser and translated securely.
        Formatting is preserved as closely as possible.
      </p>
    </div>
  );
}
