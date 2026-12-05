import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { parseNumber } from '../../utils/format';

const hasValue = (value) => value !== null && value !== undefined && String(value).trim() !== '';

/** Empty car form values used to initialize and reset the form. */
export const INITIAL_CAR = {
  plateNumber: '',
  make: '',
  model: '',
  year: '',
  mileage: '',
  hand: '',
  color: '',
  fuelType: '',
  vin: '',
  kinuyMishari: '',
  description: '',
  categoryId: '',
  images: [],
  governmentalMeta: { ownership: '', licenseValidUntil: '' },
};

/**
 * The car form plus the government plate check. A successful lookup pre-fills the
 * vehicle fields and locks the ones the registry provided; editing the plate resets
 * the verification.
 */
export default function usePlateVerification() {
  const { t } = useTranslation();
  const [car, setCar] = useState(INITIAL_CAR);
  const [registryData, setRegistryData] = useState({});
  const [verified, setVerified] = useState(false);
  const [checking, setChecking] = useState(false);
  const [plateError, setPlateError] = useState('');

  const lockedFields = useMemo(() => ({
    make: hasValue(registryData.make),
    model: hasValue(registryData.model),
    year: hasValue(registryData.year),
    color: hasValue(registryData.color),
    fuelType: hasValue(registryData.fuelType),
    vin: hasValue(registryData.vin),
    kinuyMishari: hasValue(registryData.kinuyMishari),
  }), [registryData]);

  const onPlateChange = useCallback((value) => {
    setCar((prev) => ({ ...prev, plateNumber: value }));
    setVerified(false);
    setRegistryData({});
    setPlateError('');
  }, []);

  // Maps each failure type to an accurate message: a route-level 404 or network
  // failure must NOT be reported as "plate not found in government database".
  const describeFailure = (e) => {
    const status = e.response?.status;
    const data = e.response?.data;
    if (!e.response) return t('createAuction.verifyConnectionFailed');
    if (status === 400) {
      return data?.reason === 'invalid_format'
        ? t('createAuction.plateFormatInvalid')
        : data?.error || data?.message || t('createAuction.plateFormatInvalid');
    }
    if (status === 429) return t('createAuction.verifyTooManyAttempts');
    if (status === 404) return t('createAuction.verifyServiceUnavailable');
    return t('createAuction.verifyConnectionFailed');
  };

  const verify = useCallback(async () => {
    if (checking) return;
    if (!car.plateNumber) {
      setPlateError(t('createAuction.pleaseEnterPlateNumber'));
      return;
    }
    setPlateError('');
    setVerified(false);
    setChecking(true);
    try {
      const res = await backend.verifyPlate(car.plateNumber);
      if (!res?.found) {
        // 200 + found:false is the genuine "not in the government dataset" outcome.
        setPlateError(t('createAuction.plateNotFoundGovernment'));
        setRegistryData({});
        return;
      }
      const g = res.governmentMeta || {};
      setRegistryData(g);
      setVerified(true);
      setCar((prev) => ({
        ...prev,
        plateNumber: res.normalizedPlate || g.plateNumber || prev.plateNumber,
        make: g.make || prev.make,
        model: g.model || prev.model,
        year: g.year ? String(g.year) : prev.year,
        color: g.color || prev.color,
        vin: g.vin || prev.vin,
        fuelType: g.fuelType || prev.fuelType,
        kinuyMishari: g.kinuyMishari || prev.kinuyMishari,
        governmentalMeta: {
          ownership: g.ownership || prev.governmentalMeta?.ownership || '',
          licenseValidUntil: g.licenseValidUntil || prev.governmentalMeta?.licenseValidUntil || '',
        },
      }));
    } catch (e) {
      setPlateError(describeFailure(e));
      setRegistryData({});
    } finally {
      setChecking(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [car.plateNumber, checking, t]);

  // onChange handler for a car field; ignores locked (registry-filled) fields and
  // stores the year as bare digits.
  const handleCarChange = useCallback((field) => (event) => {
    if (lockedFields[field]) return;
    const value = event.target.value;
    setCar((prev) => ({ ...prev, [field]: field === 'year' ? parseNumber(value) : value }));
  }, [lockedFields]);

  return { car, setCar, verified, checking, plateError, lockedFields, verify, onPlateChange, handleCarChange };
}
