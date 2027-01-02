// src/modules/zatca/core/invoice.ts
// مستند الهيئة: XML بصيغة UBL 2.1، توقيعه، ورمز QR للمرحلة الثانية.
//
// الـ XML يُكتب **بصيغته القانونية (C14N11) مباشرة**: سطر واحد بلا فراغات، بلا
// وسوم مختصرة، والسمات مرتبة. فبصمته = SHA-256 للنص نفسه قبل إدخال التوقيع
// والـ QR، بلا مكتبة XML على الجهاز. أي تعديل هنا يجب أن يبقي هذه الصفة.
import { sha256 } from '@noble/hashes/sha2';
import Decimal from 'decimal.js';
import { documentTotals, type DocumentTotals, type TaxedLine } from './amounts';
import type { CertificateInfo } from './certificate';
import { signBytes } from './csr';
import { concatBytes, toBase64, toHex, utf8 } from './encoding';

/** بصمة «لا مستند قبله»: أول مستند في سلسلة الوحدة */
export const FIRST_PREVIOUS_HASH =
  'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';

export type DocumentKind = 'invoice' | 'credit' | 'debit';
const TYPE_CODE: Record<DocumentKind, string> = {
  invoice: '388',
  credit: '381',
  debit: '383',
};

export interface ZatcaAddress {
  street: string;
  buildingNumber: string;
  district: string;
  city: string;
  postalCode: string;
  /** ISO 3166-1 alpha-2 */
  country: string;
}

export interface ZatcaParty {
  name: string;
  taxNumber?: string | null;
  /** هوية أخرى: CRN سجل تجاري، 700، NAT، IQA... */
  idScheme?: string | null;
  idNumber?: string | null;
  address?: ZatcaAddress | null;
}

export interface ZatcaLine extends TaxedLine {
  name: string;
  quantity: number;
  /** خصم السطر كما أُدخل (بأساس سعر الفاتورة) */
  discount?: number;
  exemptionCode?: string | null;
  exemptionReason?: string | null;
}

export interface ZatcaDocument {
  kind: DocumentKind;
  /** ضريبية (B2B: اعتماد) أو مبسطة (B2C: إبلاغ) */
  standard: boolean;
  uuid: string;
  number: string;
  issuedAt: Date;
  /** تاريخ التوريد إن سبق تاريخ المستند (ضريبية أُعيد إصدارها) */
  suppliedAt?: Date;
  /** عدّاد الوحدة ICV */
  counter: number;
  previousHash: string;
  seller: ZatcaParty;
  buyer?: ZatcaParty | null;
  lines: ZatcaLine[];
  pricesIncludeTax: boolean;
  /** UNTDID 4461: 10 نقد، 48 بطاقة، 42 تحويل، 1 غير محدد (آجل) */
  paymentCode?: string;
  /** للإشعار: رقم الفاتورة الأصلية وسببه */
  reference?: string | null;
  reason?: string | null;
}

/** محارف XML غير المسموحة تُحذف، والباقي يُهرَّب كما يكتبه C14N */
const text = (value: unknown): string =>
  String(value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const el = (name: string, content: string, attributes = ''): string =>
  `<${name}${attributes}>${content}</${name}>`;
const cbc = (name: string, value: unknown, attributes = ''): string =>
  el(`cbc:${name}`, text(value), attributes);
const cac = (name: string, ...content: string[]): string =>
  el(`cac:${name}`, content.join(''));
const amount = (name: string, value: Decimal.Value): string =>
  cbc(name, new Decimal(value).toFixed(2), ' currencyID="SAR"');
const quantityText = (value: Decimal.Value): string =>
  new Decimal(value).toDecimalPlaces(10).toFixed();

/** لحظة الإصدار بتوقيت السعودية (UTC+3 بلا توقيت صيفي) */
function riyadh(date: Date): { date: string; time: string } {
  const iso = new Date(date.getTime() + 3 * 3_600_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
}

function taxCategory(
  tag: string,
  group: { category: string; rate: number },
  exemption = '',
): string {
  return cac(
    tag,
    cbc('ID', group.category),
    cbc('Percent', new Decimal(group.rate).toFixed(2)),
    exemption,
    cac('TaxScheme', cbc('ID', 'VAT')),
  );
}

function party(input: ZatcaParty): string {
  const address = input.address;
  return cac(
    'Party',
    input.idNumber && input.idScheme
      ? cac(
          'PartyIdentification',
          cbc('ID', input.idNumber, ` schemeID="${input.idScheme}"`),
        )
      : '',
    address
      ? cac(
          'PostalAddress',
          cbc('StreetName', address.street),
          cbc('BuildingNumber', address.buildingNumber),
          cbc('CitySubdivisionName', address.district),
          cbc('CityName', address.city),
          cbc('PostalZone', address.postalCode),
          cac('Country', cbc('IdentificationCode', address.country)),
        )
      : '',
    input.taxNumber
      ? cac(
          'PartyTaxScheme',
          cbc('CompanyID', input.taxNumber),
          cac('TaxScheme', cbc('ID', 'VAT')),
        )
      : '',
    cac('PartyLegalEntity', cbc('RegistrationName', input.name)),
  );
}

function invoiceLine(
  line: ZatcaLine,
  index: number,
  pricesIncludeTax: boolean,
): string {
  const net = new Decimal(line.subtotal);
  // الخصم قبل الضريبة: سعر الفاتورة قد يكون شاملاً
  const discount = new Decimal(line.discount ?? 0)
    .div(pricesIncludeTax ? new Decimal(line.taxRate).div(100).plus(1) : 1)
    .toDecimalPlaces(2);
  return cac(
    'InvoiceLine',
    cbc('ID', index + 1),
    cbc('InvoicedQuantity', quantityText(line.quantity), ' unitCode="PCE"'),
    amount('LineExtensionAmount', net),
    discount.gt(0)
      ? cac(
          'AllowanceCharge',
          cbc('ChargeIndicator', 'false'),
          cbc('AllowanceChargeReasonCode', '95'),
          cbc('AllowanceChargeReason', 'Discount'),
          amount('Amount', discount),
        )
      : '',
    cac(
      'TaxTotal',
      amount('TaxAmount', line.taxAmount),
      amount('RoundingAmount', net.plus(line.taxAmount)),
    ),
    cac(
      'Item',
      // الهيئة تحذّر من اسم أقصر من 3 محارف
      cbc('Name', line.name.trim().length < 3 ? `صنف ${line.name}` : line.name),
      taxCategory('ClassifiedTaxCategory', {
        category: line.taxCategory,
        rate: line.taxRate,
      }),
    ),
    cac(
      'Price',
      cbc(
        'PriceAmount',
        quantityText(net.plus(discount).div(line.quantity)),
        ' currencyID="SAR"',
      ),
    ),
  );
}

const ROOT =
  '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"' +
  ' xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"' +
  ' xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"' +
  ' xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">';

const reference = (id: string, content: string): string =>
  cac(
    'AdditionalDocumentReference',
    cbc('ID', id),
    cac(
      'Attachment',
      el('cbc:EmbeddedDocumentBinaryObject', content, ' mimeCode="text/plain"'),
    ),
  );

/** جزءا المستند: ما قبل موضع الـ QR والتوقيع وما بعده */
function body(doc: ZatcaDocument, totals: DocumentTotals): [string, string] {
  const at = riyadh(doc.issuedAt);
  const note = doc.kind !== 'invoice';
  const head = [
    cbc('ProfileID', 'reporting:1.0'),
    cbc('ID', doc.number),
    cbc('UUID', doc.uuid),
    cbc('IssueDate', at.date),
    cbc('IssueTime', at.time),
    cbc(
      'InvoiceTypeCode',
      TYPE_CODE[doc.kind],
      ` name="${doc.standard ? '0100000' : '0200000'}"`,
    ),
    cbc('DocumentCurrencyCode', 'SAR'),
    cbc('TaxCurrencyCode', 'SAR'),
    note
      ? cac(
          'BillingReference',
          cac('InvoiceDocumentReference', cbc('ID', doc.reference ?? '')),
        )
      : '',
    cac(
      'AdditionalDocumentReference',
      cbc('ID', 'ICV'),
      cbc('UUID', doc.counter),
    ),
    reference('PIH', doc.previousHash),
  ].join('');
  const tail = [
    cac('AccountingSupplierParty', party(doc.seller)),
    doc.buyer
      ? cac('AccountingCustomerParty', party(doc.buyer))
      : '<cac:AccountingCustomerParty></cac:AccountingCustomerParty>',
    doc.standard
      ? cac(
          'Delivery',
          cbc(
            'ActualDeliveryDate',
            riyadh(doc.suppliedAt ?? doc.issuedAt).date,
          ),
        )
      : '',
    cac(
      'PaymentMeans',
      cbc('PaymentMeansCode', doc.paymentCode ?? '1'),
      note ? cbc('InstructionNote', doc.reason || 'مرتجع') : '',
    ),
    cac('TaxTotal', amount('TaxAmount', totals.tax)),
    cac(
      'TaxTotal',
      amount('TaxAmount', totals.tax),
      ...totals.groups.map((group) =>
        cac(
          'TaxSubtotal',
          amount('TaxableAmount', group.taxable),
          amount('TaxAmount', group.tax),
          taxCategory(
            'TaxCategory',
            group,
            group.category === 'S'
              ? ''
              : cbc('TaxExemptionReasonCode', group.exemptionCode) +
                  cbc('TaxExemptionReason', group.exemptionReason),
          ),
        ),
      ),
    ),
    cac(
      'LegalMonetaryTotal',
      amount('LineExtensionAmount', totals.net),
      amount('TaxExclusiveAmount', totals.net),
      amount('TaxInclusiveAmount', totals.gross),
      amount('AllowanceTotalAmount', 0),
      amount('PrepaidAmount', 0),
      totals.rounding ? amount('PayableRoundingAmount', totals.rounding) : '',
      amount('PayableAmount', totals.payable),
    ),
    ...doc.lines.map((line, i) => invoiceLine(line, i, doc.pricesIncludeTax)),
    '</Invoice>',
  ].join('');
  return [head, tail];
}

const DSIG = 'xmlns:ds="http://www.w3.org/2000/09/xmldsig#"';
const SHA256_URI = 'http://www.w3.org/2001/04/xmlenc#sha256';
/** الهيئة تحسب هاتين البصمتين Base64 للنص السداسي لا للبايتات */
const hexDigest = (value: string): string =>
  toBase64(utf8(toHex(sha256(utf8(value)))));

function signedProperties(certificate: CertificateInfo, at: Date): string {
  const digestMethod = `<ds:DigestMethod ${DSIG} Algorithm="${SHA256_URI}"/>`;
  const ds = (name: string, value: string): string =>
    `<ds:${name} ${DSIG}>${text(value)}</ds:${name}>`;
  return (
    '<xades:SignedProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#" Id="xadesSignedProperties">' +
    '<xades:SignedSignatureProperties>' +
    `<xades:SigningTime>${at.toISOString().slice(0, 19)}</xades:SigningTime>` +
    '<xades:SigningCertificate><xades:Cert><xades:CertDigest>' +
    digestMethod +
    ds('DigestValue', hexDigest(certificate.base64)) +
    '</xades:CertDigest><xades:IssuerSerial>' +
    ds('X509IssuerName', certificate.issuer) +
    ds('X509SerialNumber', certificate.serial) +
    '</xades:IssuerSerial></xades:Cert></xades:SigningCertificate>' +
    '</xades:SignedSignatureProperties></xades:SignedProperties>'
  );
}

function signatureExtension(
  hash: string,
  signature: string,
  certificate: CertificateInfo,
  at: Date,
): string {
  const properties = signedProperties(certificate, at);
  const transform = (xpath: string): string =>
    `<ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116"><ds:XPath>${xpath}</ds:XPath></ds:Transform>`;
  const digest = (value: string): string =>
    `<ds:DigestMethod Algorithm="${SHA256_URI}"/><ds:DigestValue>${value}</ds:DigestValue>`;
  return (
    '<ext:UBLExtensions><ext:UBLExtension>' +
    '<ext:ExtensionURI>urn:oasis:names:specification:ubl:dsig:enveloped:xades</ext:ExtensionURI>' +
    '<ext:ExtensionContent>' +
    '<sig:UBLDocumentSignatures xmlns:sig="urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2"' +
    ' xmlns:sac="urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2"' +
    ' xmlns:sbc="urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2">' +
    '<sac:SignatureInformation>' +
    '<cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID>' +
    '<sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>' +
    `<ds:Signature ${DSIG} Id="signature"><ds:SignedInfo>` +
    '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2006/12/xml-c14n11"/>' +
    '<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"/>' +
    '<ds:Reference Id="invoiceSignedData" URI=""><ds:Transforms>' +
    transform('not(//ancestor-or-self::ext:UBLExtensions)') +
    transform('not(//ancestor-or-self::cac:Signature)') +
    transform(
      "not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])",
    ) +
    '<ds:Transform Algorithm="http://www.w3.org/2006/12/xml-c14n11"/>' +
    `</ds:Transforms>${digest(hash)}</ds:Reference>` +
    '<ds:Reference Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties" URI="#xadesSignedProperties">' +
    `${digest(hexDigest(properties))}</ds:Reference></ds:SignedInfo>` +
    `<ds:SignatureValue>${signature}</ds:SignatureValue>` +
    `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate.base64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
    '<ds:Object><xades:QualifyingProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#" Target="signature">' +
    `${properties}</xades:QualifyingProperties></ds:Object></ds:Signature>` +
    '</sac:SignatureInformation></sig:UBLDocumentSignatures>' +
    '</ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>'
  );
}

const SIGNATURE_REFERENCE =
  '<cac:Signature><cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>' +
  '<cbc:SignatureMethod>urn:oasis:names:specification:ubl:dsig:enveloped:xades</cbc:SignatureMethod></cac:Signature>';

function tlv(tag: number, value: Uint8Array): Uint8Array {
  if (value.length > 255) throw new Error(`ZATCA QR field ${tag} is too long`);
  return concatBytes(Uint8Array.of(tag, value.length), value);
}

/** الاسم أطول من 255 بايت يُقص عند حد حرف كامل */
function clip(value: string): Uint8Array {
  let clipped = value.trim();
  while (utf8(clipped).length > 255) clipped = clipped.slice(0, -1);
  return utf8(clipped);
}

export interface SignedDocument {
  xml: string;
  /** بصمة المستند Base64: تصير previousHash للذي بعده */
  hash: string;
  qr: string;
  totals: DocumentTotals;
}

export interface Signer {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  certificate: CertificateInfo;
}

/** يبني المستند ويوقّعه. المبالغ يجب أن تكون مضبوطة بـ settleTax قبلها */
export function signDocument(
  doc: ZatcaDocument,
  signer: Signer,
  signedAt: Date = new Date(),
): SignedDocument {
  const totals = documentTotals(doc.lines);
  const [head, tail] = body(doc, totals);
  const digest = sha256(utf8(ROOT + head + tail));
  const hash = toBase64(digest);
  const signature = toBase64(signBytes(digest, signer.privateKey));
  const at = riyadh(doc.issuedAt);
  const qr = toBase64(
    concatBytes(
      tlv(1, clip(doc.seller.name)),
      tlv(2, utf8(doc.seller.taxNumber ?? '')),
      tlv(3, utf8(`${at.date}T${at.time}`)),
      // المبلغ المستحق (BT-115): ما طُبع على الفاتورة
      tlv(4, utf8(totals.payable.toFixed(2))),
      tlv(5, utf8(totals.tax.toFixed(2))),
      tlv(6, utf8(hash)),
      tlv(7, utf8(signature)),
      tlv(8, signer.publicKey),
      // توقيع الهيئة على الشهادة: للمبسطة وحدها
      doc.standard ? new Uint8Array() : tlv(9, signer.certificate.signature),
    ),
  );
  return {
    xml:
      ROOT +
      signatureExtension(hash, signature, signer.certificate, signedAt) +
      head +
      reference('QR', qr) +
      SIGNATURE_REFERENCE +
      tail,
    hash,
    qr,
    totals,
  };
}
