var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// (disabled):zlib
var require_zlib = __commonJS({
  "(disabled):zlib"() {
  }
});

// ../node_modules/dicom-parser/dist/dicomParser.min.js
var require_dicomParser_min = __commonJS({
  "../node_modules/dicom-parser/dist/dicomParser.min.js"(exports, module) {
    !(function(e, t) {
      "object" == typeof exports && "object" == typeof module ? module.exports = t(require_zlib()) : "function" == typeof define && define.amd ? define("dicom-parser", ["zlib"], t) : "object" == typeof exports ? exports["dicom-parser"] = t(require_zlib()) : e.dicomParser = t(e.zlib);
    })(exports, function(r) {
      return a = [function(e, t) {
        e.exports = r;
      }, function(e, t, s) {
        "use strict";
        s.r(t), s.d(t, "isStringVr", function() {
          return d;
        }), s.d(t, "isPrivateTag", function() {
          return f;
        }), s.d(t, "parsePN", function() {
          return a2;
        }), s.d(t, "parseTM", function() {
          return n2;
        }), s.d(t, "parseDA", function() {
          return o;
        }), s.d(t, "explicitElementToString", function() {
          return l;
        }), s.d(t, "explicitDataSetToJS", function() {
          return u;
        }), s.d(t, "createJPEGBasicOffsetTable", function() {
          return p;
        }), s.d(t, "parseDicomDataSetExplicit", function() {
          return q;
        }), s.d(t, "parseDicomDataSetImplicit", function() {
          return T;
        }), s.d(t, "readFixedString", function() {
          return b;
        }), s.d(t, "alloc", function() {
          return k;
        }), s.d(t, "version", function() {
          return L;
        }), s.d(t, "bigEndianByteArrayParser", function() {
          return N;
        }), s.d(t, "ByteStream", function() {
          return J;
        }), s.d(t, "sharedCopy", function() {
          return j;
        }), s.d(t, "DataSet", function() {
          return w;
        }), s.d(t, "findAndSetUNElementLength", function() {
          return y;
        }), s.d(t, "findEndOfEncapsulatedElement", function() {
          return g;
        }), s.d(t, "findItemDelimitationItemAndSetElementLength", function() {
          return x;
        }), s.d(t, "littleEndianByteArrayParser", function() {
          return M;
        }), s.d(t, "parseDicom", function() {
          return V;
        }), s.d(t, "readDicomElementExplicit", function() {
          return B;
        }), s.d(t, "readDicomElementImplicit", function() {
          return A;
        }), s.d(t, "readEncapsulatedImageFrame", function() {
          return W;
        }), s.d(t, "readEncapsulatedPixelData", function() {
          return K;
        }), s.d(t, "readEncapsulatedPixelDataFromFragments", function() {
          return _;
        }), s.d(t, "readPart10Header", function() {
          return G;
        }), s.d(t, "readSequenceItemsExplicit", function() {
          return I;
        }), s.d(t, "readSequenceItemsImplicit", function() {
          return F;
        }), s.d(t, "readSequenceItem", function() {
          return S;
        }), s.d(t, "readTag", function() {
          return h;
        });
        var r2 = { AE: true, AS: true, AT: false, CS: true, DA: true, DS: true, DT: true, FL: false, FD: false, IS: true, LO: true, LT: true, OB: false, OD: false, OF: false, OW: false, PN: true, SH: true, SL: false, SQ: false, SS: false, ST: true, TM: true, UI: true, UL: false, UN: void 0, UR: true, US: false, UT: true }, d = function(e2) {
          return r2[e2];
        }, f = function(e2) {
          e2 = parseInt(e2[4], 16);
          if (isNaN(e2)) throw "dicomParser.isPrivateTag: cannot parse last character of group";
          return e2 % 2 == 1;
        }, a2 = function(e2) {
          if (void 0 !== e2) {
            e2 = e2.split("^");
            return { familyName: e2[0], givenName: e2[1], middleName: e2[2], prefix: e2[3], suffix: e2[4] };
          }
        };
        function n2(e2, t2) {
          if (2 <= e2.length) {
            var r3 = parseInt(e2.substring(0, 2), 10), a3 = 4 <= e2.length ? parseInt(e2.substring(2, 4), 10) : void 0, n3 = 6 <= e2.length ? parseInt(e2.substring(4, 6), 10) : void 0, i3 = 8 <= e2.length ? e2.substring(7, 13) : void 0, i3 = i3 ? parseInt(i3, 10) * Math.pow(10, 6 - i3.length) : void 0;
            if (t2 && (isNaN(r3) || void 0 !== a3 && isNaN(a3) || void 0 !== n3 && isNaN(n3) || void 0 !== i3 && isNaN(i3) || r3 < 0 || 23 < r3 || a3 && (a3 < 0 || 59 < a3) || n3 && (n3 < 0 || 59 < n3) || i3 && (i3 < 0 || 999999 < i3))) throw "invalid TM '".concat(e2, "'");
            return { hours: r3, minutes: a3, seconds: n3, fractionalSeconds: i3 };
          }
          if (t2) throw "invalid TM '".concat(e2, "'");
        }
        function i2(e2, t2, r3) {
          return !isNaN(r3) && (0 < t2 && t2 <= 12 && 0 < e2 && e2 <= (function(e3, t3) {
            switch (e3) {
              case 2:
                return t3 % 4 == 0 && t3 % 100 || t3 % 400 == 0 ? 29 : 28;
              case 9:
              case 4:
              case 6:
              case 11:
                return 30;
              default:
                return 31;
            }
          })(t2, r3));
        }
        function o(e2, t2) {
          if (e2 && 8 === e2.length) {
            var r3 = parseInt(e2.substring(0, 4), 10), a3 = parseInt(e2.substring(4, 6), 10), n3 = parseInt(e2.substring(6, 8), 10);
            if (t2 && true !== i2(n3, a3, r3)) throw "invalid DA '".concat(e2, "'");
            return { year: r3, month: a3, day: n3 };
          }
          if (t2) throw "invalid DA '".concat(e2, "'");
        }
        function l(n3, e2) {
          if (void 0 === n3 || void 0 === e2) throw "dicomParser.explicitElementToString: missing required parameters";
          if (void 0 === e2.vr) throw "dicomParser.explicitElementToString: cannot convert implicit element to string";
          var t2, r3 = e2.vr, i3 = e2.tag;
          function a3(e3, t3) {
            for (var r4 = "", a4 = 0; a4 < e3; a4++) 0 !== a4 && (r4 += "/"), r4 += t3.call(n3, i3, a4).toString();
            return r4;
          }
          if (true === d(r3)) t2 = n3.string(i3);
          else {
            if ("AT" === r3) {
              var o2 = n3.uint32(i3);
              return void 0 === o2 ? void 0 : "x".concat((o2 = o2 < 0 ? 4294967295 + o2 + 1 : o2).toString(16).toUpperCase());
            }
            "US" === r3 ? t2 = a3(e2.length / 2, n3.uint16) : "SS" === r3 ? t2 = a3(e2.length / 2, n3.int16) : "UL" === r3 ? t2 = a3(e2.length / 4, n3.uint32) : "SL" === r3 ? t2 = a3(e2.length / 4, n3.int32) : "FD" === r3 ? t2 = a3(e2.length / 8, n3.double) : "FL" === r3 && (t2 = a3(e2.length / 4, n3.float));
          }
          return t2;
        }
        function u(e2, t2) {
          if (void 0 === e2) throw "dicomParser.explicitDataSetToJS: missing required parameter dataSet";
          t2 = t2 || { omitPrivateAttibutes: true, maxElementLength: 128 };
          var r3, a3 = {};
          for (r3 in e2.elements) {
            var n3 = e2.elements[r3];
            if (true !== t2.omitPrivateAttibutes || !f(r3)) if (n3.items) {
              for (var i3 = [], o2 = 0; o2 < n3.items.length; o2++) i3.push(u(n3.items[o2].dataSet, t2));
              a3[r3] = i3;
            } else {
              var s2 = void 0;
              n3.length < t2.maxElementLength && (s2 = l(e2, n3)), a3[r3] = void 0 !== s2 ? s2 : { dataOffset: n3.dataOffset, length: n3.length };
            }
          }
          return a3;
        }
        function c(e2, t2) {
          return 255 === e2.byteArray[t2] && 217 === e2.byteArray[t2 + 1];
        }
        function m(e2, t2, r3) {
          for (var a3, n3, i3 = r3; i3 < t2.fragments.length; i3++) if (a3 = e2, n3 = i3, n3 = t2.fragments[n3], !(!c(a3, n3.position + n3.length - 2) && !c(a3, n3.position + n3.length - 3))) return i3;
        }
        function p(e2, t2, r3) {
          if (void 0 === e2) throw "dicomParser.createJPEGBasicOffsetTable: missing required parameter dataSet";
          if (void 0 === t2) throw "dicomParser.createJPEGBasicOffsetTable: missing required parameter pixelDataElement";
          if ("x7fe00010" !== t2.tag) throw "dicomParser.createJPEGBasicOffsetTable: parameter 'pixelDataElement' refers to non pixel data tag (expected tag = x7fe00010'";
          if (true !== t2.encapsulatedPixelData) throw "dicomParser.createJPEGBasicOffsetTable: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (true !== t2.hadUndefinedLength) throw "dicomParser.createJPEGBasicOffsetTable: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (void 0 === t2.basicOffsetTable) throw "dicomParser.createJPEGBasicOffsetTable: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (void 0 === t2.fragments) throw "dicomParser.createJPEGBasicOffsetTable: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (t2.fragments.length <= 0) throw "dicomParser.createJPEGBasicOffsetTable: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (r3 && r3.length <= 0) throw "dicomParser.createJPEGBasicOffsetTable: parameter 'fragments' must not be zero length";
          r3 = r3 || t2.fragments;
          for (var a3 = [], n3 = 0; ; ) {
            a3.push(t2.fragments[n3].offset);
            var i3 = m(e2, t2, n3);
            if (void 0 === i3 || i3 === t2.fragments.length - 1) return a3;
            n3 = i3 + 1;
          }
        }
        function h(e2) {
          if (void 0 === e2) throw "dicomParser.readTag: missing required parameter 'byteStream'";
          var t2 = 256 * e2.readUint16() * 256, e2 = e2.readUint16();
          return "x".concat("00000000".concat((t2 + e2).toString(16)).substr(-8));
        }
        function g(e2, t2, r3) {
          if (void 0 === e2) throw "dicomParser.findEndOfEncapsulatedElement: missing required parameter 'byteStream'";
          if (void 0 === t2) throw "dicomParser.findEndOfEncapsulatedElement: missing required parameter 'element'";
          if (t2.encapsulatedPixelData = true, t2.basicOffsetTable = [], t2.fragments = [], "xfffee000" !== h(e2)) throw "dicomParser.findEndOfEncapsulatedElement: basic offset table not found";
          for (var a3 = e2.readUint32() / 4, n3 = 0; n3 < a3; n3++) {
            var i3 = e2.readUint32();
            t2.basicOffsetTable.push(i3);
          }
          for (var o2 = e2.position; e2.position < e2.byteArray.length; ) {
            var s2 = h(e2), d2 = e2.readUint32();
            if ("xfffee0dd" === s2) return e2.seek(d2), void (t2.length = e2.position - t2.dataOffset);
            if ("xfffee000" !== s2) return r3 && r3.push("unexpected tag ".concat(s2, " while searching for end of pixel data element with undefined length")), d2 > e2.byteArray.length - e2.position && (d2 = e2.byteArray.length - e2.position), t2.fragments.push({ offset: e2.position - o2 - 8, position: e2.position, length: d2 }), e2.seek(d2), void (t2.length = e2.position - t2.dataOffset);
            t2.fragments.push({ offset: e2.position - o2 - 8, position: e2.position, length: d2 }), e2.seek(d2);
          }
          r3 && r3.push("pixel data element ".concat(t2.tag, " missing sequence delimiter tag xfffee0dd"));
        }
        function y(e2, t2) {
          if (void 0 === e2) throw "dicomParser.findAndSetUNElementLength: missing required parameter 'byteStream'";
          for (var r3 = e2.byteArray.length - 8; e2.position <= r3; ) if (65534 === e2.readUint16()) {
            var a3 = e2.readUint16();
            if (57565 === a3) return 0 !== e2.readUint32() && e2.warnings("encountered non zero length following item delimiter at position ".concat(e2.position - 4, " while reading element of undefined length with tag ").concat(t2.tag)), void (t2.length = e2.position - t2.dataOffset);
          }
          t2.length = e2.byteArray.length - t2.dataOffset, e2.seek(e2.byteArray.length - e2.position);
        }
        function b(e2, t2, r3) {
          if (r3 < 0) throw "dicomParser.readFixedString - length cannot be less than 0";
          if (t2 + r3 > e2.length) throw "dicomParser.readFixedString: attempt to read past end of buffer";
          for (var a3, n3 = "", i3 = 0; i3 < r3; i3++) {
            if (0 === (a3 = e2[t2 + i3])) return t2 += r3, n3;
            n3 += String.fromCharCode(a3);
          }
          return n3;
        }
        function v(e2, t2) {
          for (var r3 = 0; r3 < t2.length; r3++) {
            var a3 = t2[r3];
            a3.enumerable = a3.enumerable || false, a3.configurable = true, "value" in a3 && (a3.writable = true), Object.defineProperty(e2, a3.key, a3);
          }
        }
        function P(e2, t2) {
          return void 0 !== e2.parser ? e2.parser : t2;
        }
        var w = (function() {
          function a3(e3, t3, r4) {
            !(function(e4, t4) {
              if (!(e4 instanceof t4)) throw new TypeError("Cannot call a class as a function");
            })(this, a3), this.byteArrayParser = e3, this.byteArray = t3, this.elements = r4;
          }
          var e2, t2, r3;
          return e2 = a3, (t2 = [{ key: "uint16", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (t3 = void 0 !== t3 ? t3 : 0, e3 && 0 !== e3.length) return P(e3, this.byteArrayParser).readUint16(this.byteArray, e3.dataOffset + 2 * t3);
          } }, { key: "int16", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (t3 = void 0 !== t3 ? t3 : 0, e3 && 0 !== e3.length) return P(e3, this.byteArrayParser).readInt16(this.byteArray, e3.dataOffset + 2 * t3);
          } }, { key: "uint32", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (t3 = void 0 !== t3 ? t3 : 0, e3 && 0 !== e3.length) return P(e3, this.byteArrayParser).readUint32(this.byteArray, e3.dataOffset + 4 * t3);
          } }, { key: "int32", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (t3 = void 0 !== t3 ? t3 : 0, e3 && 0 !== e3.length) return P(e3, this.byteArrayParser).readInt32(this.byteArray, e3.dataOffset + 4 * t3);
          } }, { key: "float", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (t3 = void 0 !== t3 ? t3 : 0, e3 && 0 !== e3.length) return P(e3, this.byteArrayParser).readFloat(this.byteArray, e3.dataOffset + 4 * t3);
          } }, { key: "double", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (t3 = void 0 !== t3 ? t3 : 0, e3 && 0 !== e3.length) return P(e3, this.byteArrayParser).readDouble(this.byteArray, e3.dataOffset + 8 * t3);
          } }, { key: "numStringValues", value: function(e3) {
            e3 = this.elements[e3];
            if (e3 && 0 < e3.length) {
              e3 = b(this.byteArray, e3.dataOffset, e3.length).match(/\\/g);
              return null === e3 ? 1 : e3.length + 1;
            }
          } }, { key: "string", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (e3 && e3.Value) return e3.Value;
            if (e3 && 0 < e3.length) {
              e3 = b(this.byteArray, e3.dataOffset, e3.length);
              return 0 <= t3 ? e3.split("\\")[t3].trim() : e3.trim();
            }
          } }, { key: "text", value: function(e3, t3) {
            e3 = this.elements[e3];
            if (e3 && 0 < e3.length) {
              e3 = b(this.byteArray, e3.dataOffset, e3.length);
              return 0 <= t3 ? e3.split("\\")[t3].replace(/ +$/, "") : e3.replace(/ +$/, "");
            }
          } }, { key: "floatString", value: function(e3, t3) {
            var r4 = this.elements[e3];
            if (r4 && 0 < r4.length) {
              t3 = this.string(e3, t3 = void 0 !== t3 ? t3 : 0);
              if (void 0 !== t3) return parseFloat(t3);
            }
          } }, { key: "intString", value: function(e3, t3) {
            var r4 = this.elements[e3];
            if (r4 && 0 < r4.length) {
              t3 = this.string(e3, t3 = void 0 !== t3 ? t3 : 0);
              if (void 0 !== t3) return parseInt(t3);
            }
          } }, { key: "attributeTag", value: function(e3) {
            var t3 = this.elements[e3];
            if (t3 && 4 === t3.length) {
              var r4 = P(t3, this.byteArrayParser).readUint16, e3 = this.byteArray, t3 = t3.dataOffset;
              return "x".concat("00000000".concat((256 * r4(e3, t3) * 256 + r4(e3, t3 + 2)).toString(16)).substr(-8));
            }
          } }]) && v(e2.prototype, t2), r3 && v(e2, r3), Object.defineProperty(e2, "prototype", { writable: false }), a3;
        })();
        function x(e2, t2) {
          if (void 0 === e2) throw "dicomParser.readDicomElementImplicit: missing required parameter 'byteStream'";
          for (var r3 = e2.byteArray.length - 8; e2.position <= r3; ) if (65534 === e2.readUint16()) {
            var a3 = e2.readUint16();
            if (57357 === a3) return 0 !== e2.readUint32() && e2.warnings("encountered non zero length following item delimiter at position ".concat(e2.position - 4, " while reading element of undefined length with tag ").concat(t2.tag)), void (t2.length = e2.position - t2.dataOffset);
          }
          t2.length = e2.byteArray.length - t2.dataOffset, e2.seek(e2.byteArray.length - e2.position);
        }
        var E = function(e2, t2) {
          if (void 0 !== e2.vr) return "SQ" === e2.vr;
          if (t2.position + 4 <= t2.byteArray.length) {
            e2 = h(t2);
            return t2.seek(-4), "xfffee000" === e2 || "xfffee0dd" === e2;
          }
          return t2.warnings.push("eof encountered before finding sequence item tag or sequence delimiter tag in peeking to determine VR"), false;
        };
        function A(e2, t2, r3) {
          if (void 0 === e2) throw "dicomParser.readDicomElementImplicit: missing required parameter 'byteStream'";
          var a3 = h(e2), a3 = { tag: a3, vr: void 0 !== r3 ? r3(a3) : void 0, length: e2.readUint32(), dataOffset: e2.position };
          return 4294967295 === a3.length && (a3.hadUndefinedLength = true), a3.tag === t2 || (!E(a3, e2) || f(a3.tag) && !a3.hadUndefinedLength ? a3.hadUndefinedLength ? x(e2, a3) : e2.seek(a3.length) : (F(e2, a3, r3), f(a3.tag) && (a3.items = void 0))), a3;
        }
        function S(e2) {
          if (void 0 === e2) throw "dicomParser.readSequenceItem: missing required parameter 'byteStream'";
          var t2 = { tag: h(e2), length: e2.readUint32(), dataOffset: e2.position };
          if ("xfffee000" !== t2.tag) throw "dicomParser.readSequenceItem: item tag (FFFE,E000) not found at offset ".concat(e2.position);
          return t2;
        }
        function D(e2, t2) {
          var r3 = S(e2);
          return 4294967295 === r3.length ? (r3.hadUndefinedLength = true, r3.dataSet = (function(e3, t3) {
            for (var r4 = {}; e3.position < e3.byteArray.length; ) {
              var a3 = A(e3, void 0, t3);
              if ("xfffee00d" === (r4[a3.tag] = a3).tag) return new w(e3.byteArrayParser, e3.byteArray, r4);
            }
            return e3.warnings.push("eof encountered before finding sequence item delimiter in sequence item of undefined length"), new w(e3.byteArrayParser, e3.byteArray, r4);
          })(e2, t2), r3.length = e2.position - r3.dataOffset) : (r3.dataSet = new w(e2.byteArrayParser, e2.byteArray, {}), T(r3.dataSet, e2, e2.position + r3.length, { vrCallback: t2 })), r3;
        }
        function F(e2, t2, r3) {
          if (void 0 === e2) throw "dicomParser.readSequenceItemsImplicit: missing required parameter 'byteStream'";
          if (void 0 === t2) throw "dicomParser.readSequenceItemsImplicit: missing required parameter 'element'";
          t2.items = [], (4294967295 === t2.length ? function(e3, t3, r4) {
            for (; e3.position + 4 <= e3.byteArray.length; ) {
              var a3 = h(e3);
              if (e3.seek(-4), "xfffee0dd" === a3) return t3.length = e3.position - t3.dataOffset, e3.seek(8);
              a3 = D(e3, r4);
              t3.items.push(a3);
            }
            e3.warnings.push("eof encountered before finding sequence delimiter in sequence of undefined length"), t3.length = e3.byteArray.length - t3.dataOffset;
          } : function(e3, t3, r4) {
            for (var a3 = t3.dataOffset + t3.length; e3.position < a3; ) {
              var n3 = D(e3, r4);
              t3.items.push(n3);
            }
          })(e2, t2, r3);
        }
        function O(e2, t2) {
          var r3 = S(e2);
          return 4294967295 === r3.length ? (r3.hadUndefinedLength = true, r3.dataSet = (function(e3, t3) {
            for (var r4 = {}; e3.position < e3.byteArray.length; ) {
              var a3 = B(e3, t3);
              if ("xfffee00d" === (r4[a3.tag] = a3).tag) return new w(e3.byteArrayParser, e3.byteArray, r4);
            }
            return t3.push("eof encountered before finding item delimiter tag while reading sequence item of undefined length"), new w(e3.byteArrayParser, e3.byteArray, r4);
          })(e2, t2), r3.length = e2.position - r3.dataOffset) : (r3.dataSet = new w(e2.byteArrayParser, e2.byteArray, {}), q(r3.dataSet, e2, e2.position + r3.length)), r3;
        }
        function I(e2, t2, r3) {
          if (void 0 === e2) throw "dicomParser.readSequenceItemsExplicit: missing required parameter 'byteStream'";
          if (void 0 === t2) throw "dicomParser.readSequenceItemsExplicit: missing required parameter 'element'";
          t2.items = [], (4294967295 === t2.length ? function(e3, t3, r4) {
            for (; e3.position + 4 <= e3.byteArray.length; ) {
              var a3 = h(e3);
              if (e3.seek(-4), "xfffee0dd" === a3) return t3.length = e3.position - t3.dataOffset, e3.seek(8);
              a3 = O(e3, r4);
              t3.items.push(a3);
            }
            r4.push("eof encountered before finding sequence delimitation tag while reading sequence of undefined length"), t3.length = e3.position - t3.dataOffset;
          } : function(e3, t3, r4) {
            for (var a3 = t3.dataOffset + t3.length; e3.position < a3; ) {
              var n3 = O(e3, r4);
              t3.items.push(n3);
            }
          })(e2, t2, r3);
        }
        var U = function(e2) {
          return "OB" === e2 || "OD" === e2 || "OL" === e2 || "OW" === e2 || "SQ" === e2 || "OF" === e2 || "UC" === e2 || "UR" === e2 || "UT" === e2 || "UN" === e2 ? 4 : 2;
        };
        function B(e2, t2, r3) {
          if (void 0 === e2) throw "dicomParser.readDicomElementExplicit: missing required parameter 'byteStream'";
          var a3 = { tag: h(e2), vr: e2.readFixedString(2) };
          return 2 === U(a3.vr) ? a3.length = e2.readUint16() : (e2.seek(2), a3.length = e2.readUint32()), a3.dataOffset = e2.position, 4294967295 === a3.length && (a3.hadUndefinedLength = true), a3.tag === r3 || ("SQ" === a3.vr ? I(e2, a3, t2) : 4294967295 === a3.length ? "x7fe00010" === a3.tag ? g(e2, a3, t2) : ("UN" === a3.vr ? F : x)(e2, a3) : e2.seek(a3.length)), a3;
        }
        function q(e2, t2, r3) {
          var a3 = 3 < arguments.length && void 0 !== arguments[3] ? arguments[3] : {};
          if (r3 = void 0 === r3 ? t2.byteArray.length : r3, void 0 === t2) throw "dicomParser.parseDicomDataSetExplicit: missing required parameter 'byteStream'";
          if (r3 < t2.position || r3 > t2.byteArray.length) throw "dicomParser.parseDicomDataSetExplicit: invalid value for parameter 'maxP osition'";
          for (var n3 = e2.elements; t2.position < r3; ) {
            var i3 = B(t2, e2.warnings, a3.untilTag);
            if ((n3[i3.tag] = i3).tag === a3.untilTag) return;
          }
          if (t2.position > r3) throw "dicomParser:parseDicomDataSetExplicit: buffer overrun";
        }
        function T(e2, t2, r3) {
          var a3 = 3 < arguments.length && void 0 !== arguments[3] ? arguments[3] : {};
          if (r3 = void 0 === r3 ? e2.byteArray.length : r3, void 0 === t2) throw "dicomParser.parseDicomDataSetImplicit: missing required parameter 'byteStream'";
          if (r3 < t2.position || r3 > t2.byteArray.length) throw "dicomParser.parseDicomDataSetImplicit: invalid value for parameter 'maxPosition'";
          for (var n3 = e2.elements; t2.position < r3; ) {
            var i3 = A(t2, a3.untilTag, a3.vrCallback);
            if ((n3[i3.tag] = i3).tag === a3.untilTag) return;
          }
        }
        function k(e2, t2) {
          if ("undefined" != typeof Buffer && e2 instanceof Buffer) return Buffer.alloc(t2);
          if (e2 instanceof Uint8Array) return new Uint8Array(t2);
          throw "dicomParser.alloc: unknown type for byteArray";
        }
        var L = "1.8.12", N = { readUint16: function(e2, t2) {
          if (t2 < 0) throw "bigEndianByteArrayParser.readUint16: position cannot be less than 0";
          if (t2 + 2 > e2.length) throw "bigEndianByteArrayParser.readUint16: attempt to read past end of buffer";
          return (e2[t2] << 8) + e2[t2 + 1];
        }, readInt16: function(e2, t2) {
          if (t2 < 0) throw "bigEndianByteArrayParser.readInt16: position cannot be less than 0";
          if (t2 + 2 > e2.length) throw "bigEndianByteArrayParser.readInt16: attempt to read past end of buffer";
          t2 = (e2[t2] << 8) + e2[t2 + 1];
          return t2 = 32768 & t2 ? t2 - 65535 - 1 : t2;
        }, readUint32: function(e2, t2) {
          if (t2 < 0) throw "bigEndianByteArrayParser.readUint32: position cannot be less than 0";
          if (t2 + 4 > e2.length) throw "bigEndianByteArrayParser.readUint32: attempt to read past end of buffer";
          return 256 * (256 * (256 * e2[t2] + e2[t2 + 1]) + e2[t2 + 2]) + e2[t2 + 3];
        }, readInt32: function(e2, t2) {
          if (t2 < 0) throw "bigEndianByteArrayParser.readInt32: position cannot be less than 0";
          if (t2 + 4 > e2.length) throw "bigEndianByteArrayParser.readInt32: attempt to read past end of buffer";
          return (e2[t2] << 24) + (e2[t2 + 1] << 16) + (e2[t2 + 2] << 8) + e2[t2 + 3];
        }, readFloat: function(e2, t2) {
          if (t2 < 0) throw "bigEndianByteArrayParser.readFloat: position cannot be less than 0";
          if (t2 + 4 > e2.length) throw "bigEndianByteArrayParser.readFloat: attempt to read past end of buffer";
          var r3 = new Uint8Array(4);
          return r3[3] = e2[t2], r3[2] = e2[t2 + 1], r3[1] = e2[t2 + 2], r3[0] = e2[t2 + 3], new Float32Array(r3.buffer)[0];
        }, readDouble: function(e2, t2) {
          if (t2 < 0) throw "bigEndianByteArrayParser.readDouble: position cannot be less than 0";
          if (t2 + 8 > e2.length) throw "bigEndianByteArrayParser.readDouble: attempt to read past end of buffer";
          var r3 = new Uint8Array(8);
          return r3[7] = e2[t2], r3[6] = e2[t2 + 1], r3[5] = e2[t2 + 2], r3[4] = e2[t2 + 3], r3[3] = e2[t2 + 4], r3[2] = e2[t2 + 5], r3[1] = e2[t2 + 6], r3[0] = e2[t2 + 7], new Float64Array(r3.buffer)[0];
        } };
        function j(e2, t2, r3) {
          if ("undefined" != typeof Buffer && e2 instanceof Buffer) return e2.slice(t2, t2 + r3);
          if (e2 instanceof Uint8Array) return new Uint8Array(e2.buffer, e2.byteOffset + t2, r3);
          throw "dicomParser.from: unknown type for byteArray";
        }
        function C(e2, t2) {
          for (var r3 = 0; r3 < t2.length; r3++) {
            var a3 = t2[r3];
            a3.enumerable = a3.enumerable || false, a3.configurable = true, "value" in a3 && (a3.writable = true), Object.defineProperty(e2, a3.key, a3);
          }
        }
        var J = (function() {
          function a3(e3, t3, r4) {
            if (!(function(e4, t4) {
              if (!(e4 instanceof t4)) throw new TypeError("Cannot call a class as a function");
            })(this, a3), void 0 === e3) throw "dicomParser.ByteStream: missing required parameter 'byteArrayParser'";
            if (void 0 === t3) throw "dicomParser.ByteStream: missing required parameter 'byteArray'";
            if (t3 instanceof Uint8Array == false && ("undefined" == typeof Buffer || t3 instanceof Buffer == false)) throw "dicomParser.ByteStream: parameter byteArray is not of type Uint8Array or Buffer";
            if (r4 < 0) throw "dicomParser.ByteStream: parameter 'position' cannot be less than 0";
            if (r4 >= t3.length) throw "dicomParser.ByteStream: parameter 'position' cannot be greater than or equal to 'byteArray' length";
            this.byteArrayParser = e3, this.byteArray = t3, this.position = r4 || 0, this.warnings = [];
          }
          var e2, t2, r3;
          return e2 = a3, (t2 = [{ key: "seek", value: function(e3) {
            if (this.position + e3 < 0) throw "dicomParser.ByteStream.prototype.seek: cannot seek to position < 0";
            this.position += e3;
          } }, { key: "readByteStream", value: function(e3) {
            if (this.position + e3 > this.byteArray.length) throw "dicomParser.ByteStream.prototype.readByteStream: readByteStream - buffer overread";
            var t3 = j(this.byteArray, this.position, e3);
            return this.position += e3, new a3(this.byteArrayParser, t3);
          } }, { key: "getSize", value: function() {
            return this.byteArray.length;
          } }, { key: "readUint16", value: function() {
            var e3 = this.byteArrayParser.readUint16(this.byteArray, this.position);
            return this.position += 2, e3;
          } }, { key: "readUint32", value: function() {
            var e3 = this.byteArrayParser.readUint32(this.byteArray, this.position);
            return this.position += 4, e3;
          } }, { key: "readFixedString", value: function(e3) {
            var t3 = b(this.byteArray, this.position, e3);
            return this.position += e3, t3;
          } }]) && C(e2.prototype, t2), r3 && C(e2, r3), Object.defineProperty(e2, "prototype", { writable: false }), a3;
        })(), M = { readUint16: function(e2, t2) {
          if (t2 < 0) throw "littleEndianByteArrayParser.readUint16: position cannot be less than 0";
          if (t2 + 2 > e2.length) throw "littleEndianByteArrayParser.readUint16: attempt to read past end of buffer";
          return e2[t2] + 256 * e2[t2 + 1];
        }, readInt16: function(e2, t2) {
          if (t2 < 0) throw "littleEndianByteArrayParser.readInt16: position cannot be less than 0";
          if (t2 + 2 > e2.length) throw "littleEndianByteArrayParser.readInt16: attempt to read past end of buffer";
          t2 = e2[t2] + (e2[t2 + 1] << 8);
          return t2 = 32768 & t2 ? t2 - 65535 - 1 : t2;
        }, readUint32: function(e2, t2) {
          if (t2 < 0) throw "littleEndianByteArrayParser.readUint32: position cannot be less than 0";
          if (t2 + 4 > e2.length) throw "littleEndianByteArrayParser.readUint32: attempt to read past end of buffer";
          return e2[t2] + 256 * e2[t2 + 1] + 256 * e2[t2 + 2] * 256 + 256 * e2[t2 + 3] * 256 * 256;
        }, readInt32: function(e2, t2) {
          if (t2 < 0) throw "littleEndianByteArrayParser.readInt32: position cannot be less than 0";
          if (t2 + 4 > e2.length) throw "littleEndianByteArrayParser.readInt32: attempt to read past end of buffer";
          return e2[t2] + (e2[t2 + 1] << 8) + (e2[t2 + 2] << 16) + (e2[t2 + 3] << 24);
        }, readFloat: function(e2, t2) {
          if (t2 < 0) throw "littleEndianByteArrayParser.readFloat: position cannot be less than 0";
          if (t2 + 4 > e2.length) throw "littleEndianByteArrayParser.readFloat: attempt to read past end of buffer";
          var r3 = new Uint8Array(4);
          return r3[0] = e2[t2], r3[1] = e2[t2 + 1], r3[2] = e2[t2 + 2], r3[3] = e2[t2 + 3], new Float32Array(r3.buffer)[0];
        }, readDouble: function(e2, t2) {
          if (t2 < 0) throw "littleEndianByteArrayParser.readDouble: position cannot be less than 0";
          if (t2 + 8 > e2.length) throw "littleEndianByteArrayParser.readDouble: attempt to read past end of buffer";
          var r3 = new Uint8Array(8);
          return r3[0] = e2[t2], r3[1] = e2[t2 + 1], r3[2] = e2[t2 + 2], r3[3] = e2[t2 + 3], r3[4] = e2[t2 + 4], r3[5] = e2[t2 + 5], r3[6] = e2[t2 + 6], r3[7] = e2[t2 + 7], new Float64Array(r3.buffer)[0];
        } };
        function G(e2) {
          var i3 = 1 < arguments.length && void 0 !== arguments[1] ? arguments[1] : {};
          if (void 0 === e2) throw "dicomParser.readPart10Header: missing required parameter 'byteArray'";
          var o2 = i3.TransferSyntaxUID, s2 = new J(M, e2);
          return (function() {
            var e3 = (function() {
              if (s2.getSize() <= 132 && o2) return false;
              if (s2.seek(128), "DICM" === s2.readFixedString(4)) return true;
              if (!(i3 || {}).TransferSyntaxUID) throw "dicomParser.readPart10Header: DICM prefix not found at location 132 - this is not a valid DICOM P10 file.";
              return s2.seek(0), false;
            })(), t2 = [], r3 = {};
            if (!e3) return s2.position = 0, { elements: { x00020010: { tag: "x00020010", vr: "UI", Value: o2 } }, warnings: t2 };
            for (; s2.position < s2.byteArray.length; ) {
              var a3 = s2.position, n3 = B(s2, t2);
              if ("x0002ffff" < n3.tag) {
                s2.position = a3;
                break;
              }
              n3.parser = M, r3[n3.tag] = n3;
            }
            return (e3 = new w(s2.byteArrayParser, s2.byteArray, r3)).warnings = s2.warnings, e3.position = s2.position, e3;
          })();
        }
        var z = "1.2.840.10008.1.2.2";
        function V(i3) {
          var o2 = 1 < arguments.length && void 0 !== arguments[1] ? arguments[1] : {};
          if (void 0 === i3) throw new Error("dicomParser.parseDicom: missing required parameter 'byteArray'");
          var e2, a3 = function(e3) {
            if (void 0 === e3.elements.x00020010) throw new Error("dicomParser.parseDicom: missing required meta header attribute 0002,0010");
            e3 = e3.elements.x00020010;
            return e3 && e3.Value || b(i3, e3.dataOffset, e3.length);
          };
          function t2(t3) {
            var e3 = a3(t3), r3 = "1.2.840.10008.1.2" !== e3, e3 = (function(e4, t4) {
              var r4 = "[object process]" === Object.prototype.toString.call("undefined" != typeof process ? process : 0);
              if ("1.2.840.10008.1.2.1.99" !== e4) return new J(e4 === z ? N : M, i3, t4);
              if (o2 && o2.inflater) {
                e4 = o2.inflater(i3, t4);
                return new J(M, e4, 0);
              }
              if (true == r4) {
                var a4 = s(0), n3 = j(i3, t4, i3.length - t4), a4 = a4.inflateRawSync(n3), n3 = k(i3, a4.length + t4);
                return i3.copy(n3, 0, 0, t4), a4.copy(n3, t4), new J(M, n3, 0);
              }
              if ("undefined" == typeof pako) throw "dicomParser.parseDicom: no inflater available to handle deflate transfer syntax";
              return a4 = i3.slice(t4), n3 = pako.inflateRaw(a4), (a4 = k(i3, n3.length + t4)).set(i3.slice(0, t4), 0), a4.set(n3, t4), new J(M, a4, 0);
            })(e3, t3.position), t3 = new w(e3.byteArrayParser, e3.byteArray, {});
            t3.warnings = e3.warnings;
            try {
              (r3 ? q : T)(t3, e3, e3.byteArray.length, o2);
            } catch (e4) {
              throw { exception: e4, dataSet: t3 };
            }
            return t3;
          }
          return (function(e3, t3) {
            for (var r3 in e3.elements) e3.elements.hasOwnProperty(r3) && (t3.elements[r3] = e3.elements[r3]);
            return void 0 !== e3.warnings && (t3.warnings = e3.warnings.concat(t3.warnings)), t3;
          })(e2 = G(i3, o2), t2(e2));
        }
        var R = function(e2, t2, r3) {
          for (var a3 = 0, n3 = t2; n3 < t2 + r3; n3++) a3 += e2[n3].length;
          return a3;
        };
        function _(e2, t2, r3, a3, n3) {
          if (n3 = n3 || t2.fragments, void 0 === e2) throw "dicomParser.readEncapsulatedPixelDataFromFragments: missing required parameter 'dataSet'";
          if (void 0 === t2) throw "dicomParser.readEncapsulatedPixelDataFromFragments: missing required parameter 'pixelDataElement'";
          if (void 0 === r3) throw "dicomParser.readEncapsulatedPixelDataFromFragments: missing required parameter 'startFragmentIndex'";
          if (void 0 === (a3 = a3 || 1)) throw "dicomParser.readEncapsulatedPixelDataFromFragments: missing required parameter 'numFragments'";
          if ("x7fe00010" !== t2.tag) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'pixelDataElement' refers to non pixel data tag (expected tag = x7fe00010";
          if (true !== t2.encapsulatedPixelData) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (true !== t2.hadUndefinedLength) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (void 0 === t2.basicOffsetTable) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (void 0 === t2.fragments) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (t2.fragments.length <= 0) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (r3 < 0) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'startFragmentIndex' must be >= 0";
          if (r3 >= t2.fragments.length) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'startFragmentIndex' must be < number of fragments";
          if (a3 < 1) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'numFragments' must be > 0";
          if (r3 + a3 > t2.fragments.length) throw "dicomParser.readEncapsulatedPixelDataFromFragments: parameter 'startFragment' + 'numFragments' < number of fragments";
          var i3 = new J(e2.byteArrayParser, e2.byteArray, t2.dataOffset), t2 = S(i3);
          if ("xfffee000" !== t2.tag) throw "dicomParser.readEncapsulatedPixelData: missing basic offset table xfffee000";
          i3.seek(t2.length);
          var o2 = i3.position;
          if (1 === a3) return j(i3.byteArray, o2 + n3[r3].offset + 8, n3[r3].length);
          for (var t2 = R(n3, r3, a3), s2 = k(i3.byteArray, t2), d2 = 0, f2 = r3; f2 < r3 + a3; f2++) for (var l2 = o2 + n3[f2].offset + 8, u2 = 0; u2 < n3[f2].length; u2++) s2[d2++] = i3.byteArray[l2++];
          return s2;
        }
        var H = function(e2, t2) {
          for (var r3 = 0; r3 < e2.length; r3++) if (e2[r3].offset === t2) return r3;
        }, Q = function(e2, t2, r3, a3) {
          if (e2 === t2.length - 1) return r3.length - a3;
          for (var n3 = t2[e2 + 1], i3 = a3 + 1; i3 < r3.length; i3++) if (r3[i3].offset === n3) return i3 - a3;
          throw "dicomParser.calculateNumberOfFragmentsForFrame: could not find fragment with offset matching basic offset table";
        };
        function W(e2, t2, r3, a3, n3) {
          if (a3 = a3 || t2.basicOffsetTable, n3 = n3 || t2.fragments, void 0 === e2) throw "dicomParser.readEncapsulatedImageFrame: missing required parameter 'dataSet'";
          if (void 0 === t2) throw "dicomParser.readEncapsulatedImageFrame: missing required parameter 'pixelDataElement'";
          if (void 0 === r3) throw "dicomParser.readEncapsulatedImageFrame: missing required parameter 'frameIndex'";
          if (void 0 === a3) throw "dicomParser.readEncapsulatedImageFrame: parameter 'pixelDataElement' does not have basicOffsetTable";
          if ("x7fe00010" !== t2.tag) throw "dicomParser.readEncapsulatedImageFrame: parameter 'pixelDataElement' refers to non pixel data tag (expected tag = x7fe00010)";
          if (true !== t2.encapsulatedPixelData) throw "dicomParser.readEncapsulatedImageFrame: parameter 'pixelDataElement' refers to pixel data element that does not have encapsulated pixel data";
          if (true !== t2.hadUndefinedLength) throw "dicomParser.readEncapsulatedImageFrame: parameter 'pixelDataElement' refers to pixel data element that does not have undefined length";
          if (void 0 === t2.fragments) throw "dicomParser.readEncapsulatedImageFrame: parameter 'pixelDataElement' refers to pixel data element that does not have fragments";
          if (0 === a3.length) throw "dicomParser.readEncapsulatedImageFrame: basicOffsetTable has zero entries";
          if (r3 < 0) throw "dicomParser.readEncapsulatedImageFrame: parameter 'frameIndex' must be >= 0";
          if (r3 >= a3.length) throw "dicomParser.readEncapsulatedImageFrame: parameter 'frameIndex' must be < basicOffsetTable.length";
          var i3 = a3[r3], i3 = H(n3, i3);
          if (void 0 === i3) throw "dicomParser.readEncapsulatedImageFrame: unable to find fragment that matches basic offset table entry";
          return _(e2, t2, i3, Q(r3, a3, n3, i3), n3);
        }
        var $ = false;
        function K(e2, t2, r3) {
          if ($ || ($ = true, console && console.log && console.log("WARNING: dicomParser.readEncapsulatedPixelData() has been deprecated")), void 0 === e2) throw "dicomParser.readEncapsulatedPixelData: missing required parameter 'dataSet'";
          if (void 0 === t2) throw "dicomParser.readEncapsulatedPixelData: missing required parameter 'element'";
          if (void 0 === r3) throw "dicomParser.readEncapsulatedPixelData: missing required parameter 'frame'";
          if ("x7fe00010" !== t2.tag) throw "dicomParser.readEncapsulatedPixelData: parameter 'element' refers to non pixel data tag (expected tag = x7fe00010)";
          if (true !== t2.encapsulatedPixelData) throw "dicomParser.readEncapsulatedPixelData: parameter 'element' refers to pixel data element that does not have encapsulated pixel data";
          if (true !== t2.hadUndefinedLength) throw "dicomParser.readEncapsulatedPixelData: parameter 'element' refers to pixel data element that does not have encapsulated pixel data";
          if (void 0 === t2.basicOffsetTable) throw "dicomParser.readEncapsulatedPixelData: parameter 'element' refers to pixel data element that does not have encapsulated pixel data";
          if (void 0 === t2.fragments) throw "dicomParser.readEncapsulatedPixelData: parameter 'element' refers to pixel data element that does not have encapsulated pixel data";
          if (r3 < 0) throw "dicomParser.readEncapsulatedPixelData: parameter 'frame' must be >= 0";
          return 0 !== t2.basicOffsetTable.length ? W(e2, t2, r3) : _(e2, t2, 0, t2.fragments.length);
        }
        t.default = { isStringVr: d, isPrivateTag: f, parsePN: a2, parseTM: n2, parseDA: o, explicitElementToString: l, explicitDataSetToJS: u, createJPEGBasicOffsetTable: p, parseDicomDataSetExplicit: q, parseDicomDataSetImplicit: T, readFixedString: b, alloc: k, version: L, bigEndianByteArrayParser: N, ByteStream: J, sharedCopy: j, DataSet: w, findAndSetUNElementLength: y, findEndOfEncapsulatedElement: g, findItemDelimitationItemAndSetElementLength: x, littleEndianByteArrayParser: M, parseDicom: V, readDicomElementExplicit: B, readDicomElementImplicit: A, readEncapsulatedImageFrame: W, readEncapsulatedPixelData: K, readEncapsulatedPixelDataFromFragments: _, readPart10Header: G, readSequenceItemsExplicit: I, readSequenceItemsImplicit: F, readSequenceItem: S, readTag: h, LEI: "1.2.840.10008.1.2", LEE: "1.2.840.10008.1.2.1" };
      }], i = {}, n.m = a, n.c = i, n.d = function(e, t, r2) {
        n.o(e, t) || Object.defineProperty(e, t, { enumerable: true, get: r2 });
      }, n.r = function(e) {
        "undefined" != typeof Symbol && Symbol.toStringTag && Object.defineProperty(e, Symbol.toStringTag, { value: "Module" }), Object.defineProperty(e, "__esModule", { value: true });
      }, n.t = function(t, e) {
        if (1 & e && (t = n(t)), 8 & e) return t;
        if (4 & e && "object" == typeof t && t && t.__esModule) return t;
        var r2 = /* @__PURE__ */ Object.create(null);
        if (n.r(r2), Object.defineProperty(r2, "default", { enumerable: true, value: t }), 2 & e && "string" != typeof t) for (var a2 in t) n.d(r2, a2, function(e2) {
          return t[e2];
        }.bind(null, a2));
        return r2;
      }, n.n = function(e) {
        var t = e && e.__esModule ? function() {
          return e.default;
        } : function() {
          return e;
        };
        return n.d(t, "a", t), t;
      }, n.o = function(e, t) {
        return Object.prototype.hasOwnProperty.call(e, t);
      }, n.p = "", n(n.s = 1);
      function n(e) {
        if (i[e]) return i[e].exports;
        var t = i[e] = { i: e, l: false, exports: {} };
        return a[e].call(t.exports, t, t.exports, n), t.l = true, t.exports;
      }
      var a, i;
    });
  }
});

// plugins/attachment-dicomviewer/web/plugin.tsx
var import_dicom_parser = __toESM(require_dicomParser_min());
import { platform } from "@oie/web-shell";
var React = platform.React;
function typeOf(att) {
  const t = att && att.type;
  return String(typeof t === "string" ? t : t && (t._ || t.$) || "").trim();
}
var META = [
  ["x00100010", "Patient Name"],
  ["x00100020", "Patient ID"],
  ["x00080060", "Modality"],
  ["x00080020", "Study Date"],
  ["x00081030", "Study Description"],
  ["x00280010", "Rows"],
  ["x00280011", "Columns"]
];
var UNCOMPRESSED = /* @__PURE__ */ new Set(["1.2.840.10008.1.2", "1.2.840.10008.1.2.1", "1.2.840.10008.1.2.2"]);
var JPEG_BASELINE = /* @__PURE__ */ new Set(["1.2.840.10008.1.2.4.50", "1.2.840.10008.1.2.4.51"]);
var COMPRESSED_NAMES = {
  "1.2.840.10008.1.2.5": "RLE Lossless",
  "1.2.840.10008.1.2.4.57": "JPEG Lossless",
  "1.2.840.10008.1.2.4.70": "JPEG Lossless (SV1)",
  "1.2.840.10008.1.2.4.80": "JPEG-LS Lossless",
  "1.2.840.10008.1.2.4.81": "JPEG-LS Near-Lossless",
  "1.2.840.10008.1.2.4.90": "JPEG 2000 Lossless",
  "1.2.840.10008.1.2.4.91": "JPEG 2000"
};
function first(str) {
  if (str == null || str === "") return null;
  const v = parseFloat(String(str).split("\\")[0]);
  return Number.isFinite(v) ? v : null;
}
function imageInfo(ds) {
  const rows = ds.uint16("x00280010") || 0;
  const cols = ds.uint16("x00280011") || 0;
  const spp = ds.uint16("x00280002") || 1;
  const bitsAllocated = ds.uint16("x00280100") || 8;
  const pixelRepresentation = ds.uint16("x00280103") || 0;
  const photometric = (ds.string("x00280004") || "MONOCHROME2").trim().toUpperCase();
  const planar = ds.uint16("x00280006") || 0;
  const numFrames = parseInt(ds.intString("x00280008") || "1", 10) || 1;
  const bigEndian = (ds.string("x00020010") || "").trim() === "1.2.840.10008.1.2.2";
  const slope = first(ds.string("x00281053")) ?? 1;
  const intercept = first(ds.string("x00281052")) ?? 0;
  const wc = first(ds.string("x00281050"));
  const ww = first(ds.string("x00281051"));
  return { rows, cols, spp, bitsAllocated, pixelRepresentation, photometric, planar, numFrames, slope, intercept, wc, ww, bigEndian };
}
function readFrame(ds, bytes, info, frame) {
  const el = ds.elements.x7fe00010;
  if (!el) return null;
  const perPixel = info.spp;
  const pixels = info.rows * info.cols * perPixel;
  const bytesPer = info.bitsAllocated <= 8 ? 1 : 2;
  const frameBytes = pixels * bytesPer;
  const start = el.dataOffset + frame * frameBytes;
  if (start + frameBytes > bytes.length) return null;
  const slice = bytes.slice(start, start + frameBytes);
  if (bytesPer === 1) return new Uint8Array(slice.buffer);
  if (info.bigEndian) {
    for (let i = 0; i + 1 < slice.length; i += 2) {
      const t = slice[i];
      slice[i] = slice[i + 1];
      slice[i + 1] = t;
    }
  }
  return info.pixelRepresentation ? new Int16Array(slice.buffer) : new Uint16Array(slice.buffer);
}
function renderGray(canvas, raw, info, wc, ww) {
  const { rows, cols, slope, intercept, photometric } = info;
  const img = canvas.getContext("2d").createImageData(cols, rows);
  const data = img.data;
  const lower = wc - ww / 2;
  const range = ww <= 0 ? 1 : ww;
  const invert = photometric === "MONOCHROME1";
  for (let i = 0; i < rows * cols; i++) {
    const v = raw[i] * slope + intercept;
    let g = (v - lower) / range * 255;
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    if (invert) g = 255 - g;
    const o = i * 4;
    data[o] = data[o + 1] = data[o + 2] = g;
    data[o + 3] = 255;
  }
  canvas.width = cols;
  canvas.height = rows;
  canvas.getContext("2d").putImageData(img, 0, 0);
}
function renderRGB(canvas, raw, info) {
  const { rows, cols, planar } = info;
  const n = rows * cols;
  const img = canvas.getContext("2d").createImageData(cols, rows);
  const data = img.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (planar) {
      data[o] = raw[i];
      data[o + 1] = raw[n + i];
      data[o + 2] = raw[2 * n + i];
    } else {
      data[o] = raw[i * 3];
      data[o + 1] = raw[i * 3 + 1];
      data[o + 2] = raw[i * 3 + 2];
    }
    data[o + 3] = 255;
  }
  canvas.width = cols;
  canvas.height = rows;
  canvas.getContext("2d").putImageData(img, 0, 0);
}
async function drawJpegFrame(canvas, ds, info, frame, current) {
  const el = ds.elements.x7fe00010;
  const frameBytes = import_dicom_parser.default.readEncapsulatedImageFrame(ds, el, frame);
  const bitmap = await createImageBitmap(new Blob([frameBytes], { type: "image/jpeg" }));
  try {
    if (!current()) return;
    canvas.width = bitmap.width || info.cols;
    canvas.height = bitmap.height || info.rows;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close && bitmap.close();
  }
}
var THUMB_LIMIT = 64;
var THUMB_PX = 44;
function Filmstrip({ state, frame, win, onPick, expanded }) {
  const { ds, bytes, info, kind } = state;
  const stripRef = React.useRef(null);
  const drawable = kind === "raw" && info.numFrames <= THUMB_LIMIT;
  React.useEffect(() => {
    if (!drawable || !stripRef.current) return;
    const off = document.createElement("canvas");
    const tiles = stripRef.current.querySelectorAll("canvas[data-frame]");
    for (const tile of tiles) {
      const f = Number(tile.getAttribute("data-frame"));
      try {
        const raw = readFrame(ds, bytes, info, f);
        if (!raw) continue;
        if (info.spp >= 3) renderRGB(off, raw, info);
        else if (win) renderGray(off, raw, info, win.c, win.w);
        else continue;
        tile.width = THUMB_PX;
        tile.height = THUMB_PX;
        const ctx = tile.getContext("2d");
        ctx.clearRect(0, 0, THUMB_PX, THUMB_PX);
        const scale = Math.min(THUMB_PX / info.cols, THUMB_PX / info.rows);
        const w = info.cols * scale, h = info.rows * scale;
        ctx.drawImage(off, (THUMB_PX - w) / 2, (THUMB_PX - h) / 2, w, h);
      } catch {
      }
    }
  }, [ds, bytes, info, win, drawable]);
  const frames = [];
  for (let f = 0; f < info.numFrames; f++) frames.push(f);
  return /* @__PURE__ */ React.createElement(
    "div",
    {
      ref: stripRef,
      className: expanded ? "flex gap-1.5 overflow-x-auto py-1.5 px-3.5 border-t border-line bg-bg1 flex-none" : "flex gap-1.5 overflow-x-auto py-1.5 px-1 border border-line rounded-[5px] bg-bg1"
    },
    frames.map((f) => /* @__PURE__ */ React.createElement(
      "button",
      {
        key: f,
        type: "button",
        title: `Frame ${f + 1}`,
        "aria-label": `Frame ${f + 1}`,
        "aria-pressed": f === frame,
        onClick: () => onPick(f),
        className: f === frame ? "flex-none w-[46px] h-[46px] rounded-[4px] border-2 border-accent bg-black overflow-hidden p-0 grid place-items-center" : "flex-none w-[46px] h-[46px] rounded-[4px] border-2 border-transparent bg-black overflow-hidden p-0 grid place-items-center"
      },
      drawable ? /* @__PURE__ */ React.createElement("canvas", { "data-frame": f, width: THUMB_PX, height: THUMB_PX, style: { display: "block" } }) : /* @__PURE__ */ React.createElement("span", { className: "mono text-[10px] text-text-dim" }, f + 1)
    ))
  );
}
function register(platform2) {
  function DicomViewer({ attachment, channelId, messageId, platform: platform3 }) {
    const key = JSON.stringify([channelId, messageId, attachment.id]);
    const [state, setState] = React.useState({ status: "loading", key });
    const [attempt, retry] = React.useReducer((value) => value + 1, 0);
    const [frame, setFrame] = React.useState(0);
    const [win, setWin] = React.useState(null);
    const [zoom, setZoom] = React.useState(1);
    const [pan, setPan] = React.useState({ x: 0, y: 0 });
    const [fitMode, setFitMode] = React.useState(false);
    const [expanded, setExpanded] = React.useState(false);
    const [stageSize, setStageSize] = React.useState({ w: 0, h: 0 });
    const [rootWidth, setRootWidth] = React.useState(0);
    const [decodeError, setDecodeError] = React.useState(null);
    const canvasRef = React.useRef(null);
    const stageRef = React.useRef(null);
    const rootRef = React.useRef(null);
    const info = state.info;
    const resetPan = React.useCallback(
      () => setPan((p) => p.x === 0 && p.y === 0 ? p : { x: 0, y: 0 }),
      []
    );
    React.useEffect(() => {
      let cancelled = false;
      setState({ status: "loading", key });
      setFrame(0);
      setWin(null);
      setZoom(1);
      resetPan();
      setFitMode(false);
      setDecodeError(null);
      (async () => {
        try {
          const msg = await platform3.api.messages.get(channelId, messageId);
          if (cancelled) return;
          const entries = platform3.api.asList(msg?.connectorMessages?.entry ?? msg?.connectorMessages);
          const cms = entries.map((e) => e.connectorMessage ?? e).filter(Boolean);
          const cm = cms.find((c) => String(c.metaDataId) === "0") || cms[0];
          if (!cm) throw new Error("no connector message found for this message");
          const b64 = String(await platform3.api.messages.getDicom(channelId, messageId, cm) ?? "").replace(/\s+/g, "");
          if (cancelled) return;
          if (!b64) throw new Error("the reassembled DICOM is empty");
          let bin;
          try {
            bin = atob(b64);
          } catch {
            throw new Error("the attachment content is not valid Base64");
          }
          const bytes2 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes2[i] = bin.charCodeAt(i);
          if (bytes2.length < 132 || String.fromCharCode(bytes2[128], bytes2[129], bytes2[130], bytes2[131]) !== "DICM") {
            throw new Error("not a valid DICOM object (missing the DICM header) \u2014 the message content may not be raw binary DICOM");
          }
          let ds;
          try {
            ds = import_dicom_parser.default.parseDicom(bytes2);
          } catch (pe) {
            throw new Error("could not parse the DICOM dataset" + (pe && (pe.message || pe.exception) ? `: ${pe.message || pe.exception}` : ""));
          }
          const ts = (ds.string("x00020010") || "").trim();
          const info2 = imageInfo(ds);
          const meta2 = {};
          for (const [tag] of META) {
            const v = ds.string(tag);
            if (v) meta2[tag] = v.trim();
          }
          const kind2 = UNCOMPRESSED.has(ts) ? "raw" : JPEG_BASELINE.has(ts) ? "jpeg" : COMPRESSED_NAMES[ts] ? "unsupported" : ds.elements.x7fe00010 && !ds.elements.x7fe00010.encapsulatedPixelData ? "raw" : "unsupported";
          if (cancelled) return;
          setWin(info2.wc != null && info2.ww != null ? { c: info2.wc, w: info2.ww } : null);
          setState({ status: "ready", key, bytes: bytes2, ds, ts, info: info2, meta: meta2, kind: kind2, tsName: COMPRESSED_NAMES[ts] || ts });
        } catch (e) {
          if (!cancelled) setState({ status: "error", key, message: e.message });
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [channelId, messageId, attachment.id, key, platform3.api, resetPan, attempt]);
    React.useEffect(() => {
      if (state.status !== "ready" || state.kind !== "raw" || win || state.info.spp > 1) return;
      const raw = readFrame(state.ds, state.bytes, state.info, frame);
      if (!raw) return;
      let min = Infinity, max = -Infinity;
      for (let i = 0; i < raw.length; i++) {
        const v = raw[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const s = state.info.slope, ic = state.info.intercept;
      min = min * s + ic;
      max = max * s + ic;
      setWin({ c: (min + max) / 2, w: Math.max(1, max - min) });
    }, [state, frame, win]);
    React.useEffect(() => {
      if (state.status !== "ready" || !canvasRef.current) return;
      const cv = canvasRef.current;
      try {
        if (state.kind === "jpeg") {
          setDecodeError(null);
          let current = true;
          cv.getContext("2d").clearRect(0, 0, cv.width, cv.height);
          drawJpegFrame(cv, state.ds, state.info, frame, () => current).catch((e) => {
            if (current) setDecodeError(e && e.message ? e.message : "the browser could not decode this frame");
          });
          return () => {
            current = false;
          };
        }
        if (state.kind !== "raw") return;
        const raw = readFrame(state.ds, state.bytes, state.info, frame);
        if (!raw) return;
        if (state.info.spp >= 3) renderRGB(cv, raw, state.info);
        else if (win) renderGray(cv, raw, state.info, win.c, win.w);
      } catch {
      }
    }, [state, frame, win]);
    React.useEffect(() => {
      const el = stageRef.current;
      if (!el || typeof ResizeObserver === "undefined") return void 0;
      const ro = new ResizeObserver((entries) => {
        const r = entries[0].contentRect;
        const w = Math.round(r.width), h = Math.round(r.height);
        setStageSize((s) => s.w === w && s.h === h ? s : { w, h });
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, [state.status]);
    React.useEffect(() => {
      const el = rootRef.current;
      if (!el || typeof ResizeObserver === "undefined") return void 0;
      const ro = new ResizeObserver((entries) => {
        const w = Math.round(entries[0].contentRect.width);
        setRootWidth((prev) => prev === w ? prev : w);
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, [state.status]);
    React.useEffect(() => {
      const el = rowRef.current;
      if (!el || typeof ResizeObserver === "undefined") return void 0;
      const ro = new ResizeObserver((entries) => {
        const w = Math.round(entries[0].contentRect.width);
        setRowWidth((prev) => prev === w ? prev : w);
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, [state.status, expanded]);
    const [availH, setAvailH] = React.useState(0);
    const [rowWidth, setRowWidth] = React.useState(0);
    const rowRef = React.useRef(null);
    React.useEffect(() => {
      if (expanded || state.status !== "ready") return void 0;
      const el = rootRef.current;
      if (!el || typeof ResizeObserver === "undefined") return void 0;
      const host = el.closest('[role="tabpanel"]') || el.closest(".overflow-auto");
      if (!host) return void 0;
      const measure = () => {
        const avail = host.clientHeight;
        if (!avail) return;
        const top = el.getBoundingClientRect().top - host.getBoundingClientRect().top;
        let inset = 0;
        for (let n = el; n && n.parentElement && n !== host; n = n.parentElement) {
          inset += parseFloat(getComputedStyle(n).marginBottom) || 0;
          inset += parseFloat(getComputedStyle(n.parentElement).paddingBottom) || 0;
        }
        const h = Math.max(120, Math.floor(avail - top - inset - 1));
        setAvailH((prev) => prev === h ? prev : h);
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(host);
      return () => ro.disconnect();
    }, [expanded, state.status, rootWidth, info]);
    const fitZoom = React.useCallback(() => {
      if (!info || !info.cols || !info.rows) return 1;
      const w = expanded ? stageSize.w : rowWidth;
      const h = expanded ? stageSize.h : availH;
      if (!w || !h) return 1;
      return Math.min(w / info.cols, h / info.rows);
    }, [info, expanded, stageSize.w, stageSize.h, rowWidth, availH]);
    React.useEffect(() => {
      if (!fitMode || state.status !== "ready") return;
      setZoom(fitZoom());
      resetPan();
    }, [fitMode, fitZoom, state.status, resetPan]);
    const fit = () => {
      setFitMode(true);
    };
    const actual = () => {
      setFitMode(false);
      setZoom(1);
      resetPan();
    };
    const clampZoom = (z) => Math.max(0.05, Math.min(40, z));
    const zoomAt = (nextZoom, sx, sy) => {
      const z = clampZoom(nextZoom);
      setPan((p) => ({
        x: sx - (sx - p.x) / zoom * z,
        y: sy - (sy - p.y) / zoom * z
      }));
      setFitMode(false);
      setZoom(z);
    };
    const zoomStep = (factor) => zoomAt(zoom * factor, 0, 0);
    const onWheel = (e) => {
      if (state.status !== "ready") return;
      e.preventDefault();
      const box = stageRef.current.getBoundingClientRect();
      const sx = e.clientX - box.left - box.width / 2;
      const sy = e.clientY - box.top - box.height / 2;
      zoomAt(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), sx, sy);
    };
    const grayscaleDrag = state.status === "ready" && state.kind === "raw" && info && info.spp < 3 && !!win;
    const onPointerDown = (e) => {
      if (state.status !== "ready" || e.button !== 0) return;
      const panning = e.shiftKey || !grayscaleDrag;
      const startX = e.clientX, startY = e.clientY;
      const start = panning ? { ...pan } : { ...win };
      const sens = Math.max(1, win ? win.w : 256) / 256;
      e.currentTarget.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = ev.clientX - startX, dy = ev.clientY - startY;
        if (panning) {
          setPan({ x: start.x + dx, y: start.y + dy });
          setFitMode(false);
        } else {
          setWin({
            w: Math.max(1, start.w + dx * sens * 2),
            c: start.c + dy * sens * 2
          });
        }
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
    const autoWindow = () => {
      if (!info || state.kind !== "raw") return;
      const raw = readFrame(state.ds, state.bytes, info, frame);
      if (!raw) return;
      let min = Infinity, max = -Infinity;
      for (let i = 0; i < raw.length; i++) {
        const v = raw[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      min = min * info.slope + info.intercept;
      max = max * info.slope + info.intercept;
      setWin({ c: (min + max) / 2, w: Math.max(1, max - min) });
    };
    const frameCount = info ? info.numFrames : 1;
    const previousFrameButton = React.useRef(null);
    const nextFrameButton = React.useRef(null);
    const stepFrame = (delta) => {
      const index = Math.max(0, Math.min(frameCount - 1, frame + delta));
      if (index === 0 && document.activeElement === previousFrameButton.current || index === frameCount - 1 && document.activeElement === nextFrameButton.current) {
        rootRef.current?.focus({ preventScroll: true });
      }
      setFrame(index);
    };
    const fullScreenButton = React.useRef(null);
    const wasExpanded = React.useRef(false);
    React.useLayoutEffect(() => {
      if (expanded) rootRef.current?.focus();
      else if (wasExpanded.current) fullScreenButton.current?.focus();
      wasExpanded.current = expanded;
    }, [expanded]);
    const onKeyDown = (e) => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey && e.key !== "Tab") return;
      if (expanded && e.key === "Escape" && !e.repeat) {
        e.preventDefault();
        setExpanded(false);
        return;
      }
      if (expanded && e.key === "Tab") {
        const items = e.currentTarget.querySelectorAll("input:enabled,button:enabled");
        const first2 = items[0], last = items[items.length - 1];
        if (e.shiftKey && (e.target === first2 || e.target === e.currentTarget)) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && e.target === last) {
          e.preventDefault();
          first2?.focus();
        }
        return;
      }
      if (e.target.matches("input,textarea,select")) return;
      if (e.shiftKey && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
        e.preventDefault();
        setFitMode(false);
        setPan((p) => ({
          x: p.x + (e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0),
          y: p.y + (e.key === "ArrowUp" ? -16 : e.key === "ArrowDown" ? 16 : 0)
        }));
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        stepFrame(e.key === "ArrowLeft" ? -1 : 1);
      }
    };
    if (state.key !== key || state.status === "loading") {
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { className: "text-text-faint text-[10px]" }, "Loading DICOM\u2026"));
    }
    if (state.status === "error") {
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { className: "text-text-faint" }, `Could not load DICOM: ${state.message}`), /* @__PURE__ */ React.createElement("button", { type: "button", className: "btn", onClick: () => retry() }, "Retry"));
    }
    const { bytes, meta, kind, tsName } = state;
    const renders = kind === "raw" || kind === "jpeg";
    const grayscale = kind === "raw" && info.spp < 3;
    const saveDicom = async () => {
      const user = platform3.store.getState("user");
      const host = rootRef.current;
      const current = () => !!user && platform3.store.getState("user") === user && !!host?.isConnected && rootRef.current === host;
      if (!current()) return;
      try {
        await platform3.ui.saveFile(
          `attachment-${attachment.id}.dcm`,
          "application/dicom",
          () => new Blob([bytes], { type: "application/dicom" }),
          () => {
            if (!current()) throw new Error("The DICOM viewer is no longer active.");
          }
        );
      } catch (error) {
        if (current()) platform3.ui.toast(`Failed to save DICOM: ${error.message || error}`, "error");
      }
    };
    const metaRows = META.filter(([tag]) => meta[tag]).map(([tag, label]) => /* @__PURE__ */ React.createElement("tr", { key: tag }, /* @__PURE__ */ React.createElement("td", { className: "font-semibold pr-4" }, label), /* @__PURE__ */ React.createElement("td", { className: "mono" }, meta[tag])));
    const title = `DICOM object \u2014 ${info.cols}\xD7${info.rows}${info.numFrames > 1 ? `, ${info.numFrames} frames` : ""} \u2014 ${bytes.length.toLocaleString()} bytes`;
    const rootCls = expanded ? "modal flex flex-col" : "flex flex-col gap-1.5";
    const toolbar = (
      /* NEVER wraps: a second toolbar row steals ~35px from the image in a
         pane that has little to spare, and it made the height below the
         toolbar unpredictable. Too narrow to fit, the toolbar scrolls
         sideways instead. */
      /* @__PURE__ */ React.createElement("div", { className: "flex items-center gap-3 flex-nowrap overflow-x-auto text-[11px] py-1.5 px-2 bg-bg1 border border-line rounded-[5px]" }, !expanded && /* @__PURE__ */ React.createElement("span", { className: "mono text-text-faint whitespace-nowrap" }, `${info.cols}\xD7${info.rows}`), info.numFrames > 1 && /* @__PURE__ */ React.createElement("span", { className: "inline-flex items-center gap-1.5" }, /* @__PURE__ */ React.createElement(
        "button",
        {
          ref: previousFrameButton,
          className: "btn btn-sm",
          title: "Previous frame (\u2190)",
          disabled: frame <= 0,
          onClick: () => stepFrame(-1)
        },
        "\u2039"
      ), /* @__PURE__ */ React.createElement("span", { className: "mono" }, `Frame ${frame + 1} / ${info.numFrames}`), /* @__PURE__ */ React.createElement(
        "button",
        {
          ref: nextFrameButton,
          className: "btn btn-sm",
          title: "Next frame (\u2192)",
          disabled: frame >= info.numFrames - 1,
          onClick: () => stepFrame(1)
        },
        "\u203A"
      )), /* @__PURE__ */ React.createElement("span", { className: "inline-flex items-center gap-1.5" }, /* @__PURE__ */ React.createElement("span", { className: "text-text-faint" }, "Zoom"), /* @__PURE__ */ React.createElement("button", { className: "btn btn-sm", "aria-label": "Zoom out", title: "Zoom out", onClick: () => zoomStep(1 / 1.25) }, "\u2212"), /* @__PURE__ */ React.createElement("span", { className: "mono w-[42px] text-center" }, `${Math.round(zoom * 100)}%`), /* @__PURE__ */ React.createElement("button", { className: "btn btn-sm", "aria-label": "Zoom in", title: "Zoom in", onClick: () => zoomStep(1.25) }, "+"), /* @__PURE__ */ React.createElement(
        "button",
        {
          className: fitMode ? "btn btn-sm btn-primary" : "btn btn-sm",
          title: "Fit the image to the pane",
          onClick: fit
        },
        "Fit"
      ), /* @__PURE__ */ React.createElement("button", { className: "btn btn-sm", title: "Show at actual size", onClick: actual }, "1:1")), grayscale && win && /* @__PURE__ */ React.createElement("span", { className: "inline-flex items-center gap-1.5" }, /* @__PURE__ */ React.createElement("span", { className: "text-text-faint" }, "Level"), /* @__PURE__ */ React.createElement(
        "input",
        {
          type: "range",
          "aria-label": "Level",
          min: info.intercept,
          max: info.intercept + 4096 * info.slope,
          step: "1",
          value: win.c,
          onChange: (e) => setWin((w) => ({ ...w, c: parseFloat(e.target.value) }))
        }
      ), /* @__PURE__ */ React.createElement("span", { className: "text-text-faint" }, "Window"), /* @__PURE__ */ React.createElement(
        "input",
        {
          type: "range",
          "aria-label": "Window",
          min: "1",
          max: Math.max(2, 4096 * info.slope),
          step: "1",
          value: win.w,
          onChange: (e) => setWin((w) => ({ ...w, w: parseFloat(e.target.value) }))
        }
      ), /* @__PURE__ */ React.createElement(
        "button",
        {
          className: "btn btn-sm",
          title: "Window/level from this frame's own range",
          onClick: autoWindow
        },
        "Auto"
      )), /* @__PURE__ */ React.createElement("span", { className: "flex-1" }), (expanded || rootWidth >= 1400) && /* @__PURE__ */ React.createElement("span", { className: "text-text-faint whitespace-nowrap" }, grayscaleDrag ? "drag = level/window \xB7 shift-drag = pan \xB7 wheel = zoom \xB7 Shift+arrows = pan" : "drag = pan \xB7 wheel = zoom \xB7 Shift+arrows = pan"), !expanded && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement(
        "button",
        {
          className: "btn btn-sm",
          ref: fullScreenButton,
          title: "Open full screen",
          onClick: () => setExpanded(true)
        },
        "\u2922 Full Screen"
      ), /* @__PURE__ */ React.createElement("button", { className: "btn btn-sm", onClick: saveDicom }, "Save DICOM")))
    );
    const stage = /* @__PURE__ */ React.createElement(
      "div",
      {
        ref: stageRef,
        className: expanded ? "relative flex-1 min-w-0 min-h-0 overflow-hidden bg-black touch-none" : "relative flex-none overflow-hidden bg-black border border-line rounded-[5px] touch-none",
        style: {
          cursor: grayscaleDrag ? "crosshair" : "grab",
          /* Inline the box is the IMAGE at the current zoom — the
             pre-branch behaviour, which showed a 256px object at 256px
             and let the tab scroll, rather than shrinking it to fit a
             short pane. Capped so a large series cannot run away with
             the page; past the cap, drag pans. */
          ...expanded ? null : {
            width: `${Math.round(info.cols * zoom)}px`,
            height: `${Math.round(info.rows * zoom)}px`,
            maxWidth: "100%",
            maxHeight: "60vh"
          }
        },
        onWheel,
        onPointerDown,
        onDoubleClick: () => fitMode ? actual() : fit()
      },
      /* @__PURE__ */ React.createElement(
        "canvas",
        {
          ref: canvasRef,
          style: {
            position: "absolute",
            left: "50%",
            top: "50%",
            transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            imageRendering: "pixelated",
            display: "block"
          }
        }
      )
    );
    const metaBeside = metaRows.length > 0 && (expanded || rootWidth >= 620);
    const metaPanel = metaBeside ? (
      /* Inline it takes the width the image no longer claims (capped, so
         the rows do not stretch into a sparse band on a wide pane). */
      /* @__PURE__ */ React.createElement("div", { className: expanded ? "w-[250px] flex-none overflow-auto border-l border-line bg-pane-bg" : "flex-1 min-w-0 max-w-[420px] h-full overflow-auto" }, /* @__PURE__ */ React.createElement("table", { className: "dt w-full" }, /* @__PURE__ */ React.createElement("tbody", null, metaRows)))
    ) : null;
    const viewer = /* @__PURE__ */ React.createElement(
      "div",
      {
        ref: rootRef,
        "aria-label": title,
        className: rootCls,
        tabIndex: 0,
        onKeyDown,
        style: expanded ? { width: "calc(100vw - 40px)", height: "calc(100vh - 40px)", maxHeight: "none" } : void 0,
        ...expanded ? { role: "dialog", "aria-modal": true, "data-state": "open" } : null
      },
      /* @__PURE__ */ React.createElement("div", { className: expanded ? "modal-header" : "hidden" }, /* @__PURE__ */ React.createElement("span", null, title), expanded && /* @__PURE__ */ React.createElement(
        "button",
        {
          className: "icon-btn",
          title: "Close (Esc)",
          "aria-label": "Close",
          onClick: () => setExpanded(false)
        },
        "\u2715"
      )),
      /* @__PURE__ */ React.createElement("div", { className: expanded ? "px-3.5 pt-2.5 flex-none" : "flex-none" }, toolbar),
      renders ? (
        /* The image row takes whatever the toolbar left over, in
           both modes — nothing here is a fixed height. */
        /* @__PURE__ */ React.createElement(
          "div",
          {
            ref: rowRef,
            className: expanded ? "flex flex-1 min-h-0" : "flex gap-2 items-start"
          },
          stage,
          metaPanel
        )
      ) : /* @__PURE__ */ React.createElement("div", { className: expanded ? "p-3.5 flex-1 overflow-auto" : "" }, /* @__PURE__ */ React.createElement("div", { className: "text-text-faint text-[11px]" }, `This DICOM object uses a compressed transfer syntax (${tsName}). Inline preview currently supports uncompressed and JPEG DICOM \u2014 click Save DICOM to open it in a full viewer.`), metaRows.length > 0 && /* @__PURE__ */ React.createElement("table", { className: "dt mt-[13px]" }, /* @__PURE__ */ React.createElement("tbody", null, metaRows))),
      decodeError && /* @__PURE__ */ React.createElement("div", { className: expanded ? "text-text-faint text-[11px] px-3.5 py-1.5 flex-none" : "text-text-faint text-[11px]" }, `Could not decode this JPEG frame: ${decodeError}`),
      renders && info.numFrames > 1 && /* @__PURE__ */ React.createElement(Filmstrip, { state, frame, win, onPick: setFrame, expanded }),
      renders && metaRows.length > 0 && !metaBeside && /* @__PURE__ */ React.createElement("table", { className: "dt self-start" }, /* @__PURE__ */ React.createElement("tbody", null, metaRows)),
      expanded && /* @__PURE__ */ React.createElement("div", { className: "modal-foot" }, /* @__PURE__ */ React.createElement("button", { className: "btn", onClick: saveDicom }, "Save DICOM"), /* @__PURE__ */ React.createElement("button", { className: "btn btn-primary", onClick: () => setExpanded(false) }, "Close"))
    );
    return /* @__PURE__ */ React.createElement(
      "div",
      {
        className: expanded ? "modal-overlay" : "contents",
        onMouseDown: expanded ? (e) => {
          if (e.target === e.currentTarget) setExpanded(false);
        } : void 0
      },
      viewer
    );
  }
  platform2.registerAttachmentViewer({
    id: "dicomviewer",
    // Reassembles the WHOLE message DICOM, so render once for all of a
    // message's pixel-data attachments (Swing DICOMViewer.handleMultiple).
    handleMultiple: true,
    canHandle: (att) => /dicom|dcm/i.test(typeOf(att)),
    component: DicomViewer
  });
}
export {
  register
};
/*! Bundled license information:

dicom-parser/dist/dicomParser.min.js:
  (*! dicom-parser - 1.8.12 - 2023-02-20 | (c) 2017 Chris Hafey | https://github.com/cornerstonejs/dicomParser *)
*/
