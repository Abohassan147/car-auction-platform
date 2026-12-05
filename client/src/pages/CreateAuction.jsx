import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { backend } from '../services/backend';
import ImagePicker from '../components/ImagePicker';
import usePlateVerification from './create-auction/usePlateVerification';
import useAuctionSchedule from './create-auction/useAuctionSchedule';
import { describeListingError, submitListing } from './create-auction/submitListing';
import { CarDetailsFields, Field, FormSection, PlateVerifyField, ScheduleFields } from './create-auction/fields';
import { INPUT_CLASS } from '../constants/formStyles';
import { formatNumber, parseNumber } from '../utils/format';
import { getErrorMessage } from '../utils/errorHandler';
import { usePolicy } from '../context/PolicyContext';
import usePageTitle from '../hooks/usePageTitle';

/**
 * Create Auction page (route: /auctions/new, protected). A seller first verifies a
 * license plate against the government registry (which pre-fills and locks vehicle
 * fields), then adds photos, details, a starting price, and a schedule. On submit
 * the photos are uploaded, the car and auction records created, and the seller is
 * sent to the new auction (the car is rolled back if auction creation fails).
 */
export default function CreateAuction() {
    const { t } = useTranslation();
  usePageTitle(t('createAuction.title'));
  const { maxListingImages } = usePolicy();
  const { user } = useAuth();
  const navigate = useNavigate();
  const plate = usePlateVerification();
  const schedule = useAuctionSchedule();
  const [images, setImages] = useState([]);
  const [categories, setCategories] = useState([]);
  const [startPrice, setStartPrice] = useState('');
  const [reservePrice, setReservePrice] = useState('');
  const [buyNowPrice, setBuyNowPrice] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    backend.categories().then(setCategories).catch((e) => {
      setError(getErrorMessage(e, t('createAuction.failedToLoadCategories')));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keeps the starting price formatted with thousand separators.
  const handleStartPriceChange = (event) => {
    const parsed = parseNumber(event.target.value);
    setStartPrice(parsed ? formatNumber(parsed) : '');
  };
  const formatInto = (setter) => (event) => {
    const parsed = parseNumber(event.target.value);
    setter(parsed ? formatNumber(parsed) : '');
  };

  const onSubmit = async (e) => {
    e.preventDefault();
    if (!user) { setError(t('createAuction.pleaseLogInFirst')); return; }
    if (!plate.verified) { setError(t('createAuction.pleaseVerifyPlateFirst')); return; }
    if (!images.length) { setError(t('createAuction.addAtLeastOneImage')); return; }
    if (schedule.durationInvalid) { setError(t('createAuction.durationMustBeAtLeast1Minute')); return; }
    if (schedule.startAtInvalid) { setError(t('createAuction.startTimeMustBeAtLeast1Minute')); return; }
    setError('');
    setLoading(true);
    try {
      // Computed now, not at mount: uploads may take minutes.
      const startsAt = schedule.computeStartAt();
      const endsAt = new Date(startsAt.getTime() + schedule.durationMinutes * 60_000);
      const auction = await submitListing({ car: plate.car, images, startPrice, reservePrice, buyNowPrice, startsAt, endsAt });
      navigate(`/auctions/${auction._id}`);
    } catch (err) {
      setError(describeListingError(err, t));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden min-h-[70vh] flex items-center justify-center px-4">
      <form onSubmit={onSubmit} className="w-full max-w-3xl surface-card rounded-2xl shadow p-6 space-y-6 animate-fade-up min-w-0">
        <h1 className="text-2xl font-bold text-center">{t('createAuction.title')}</h1>
        {error && <div role="alert" className="text-red-600 text-sm text-center">{error}</div>}

        <FormSection title={t('createAuction.section1Title')} description={t('createAuction.section1Description')} className="!space-y-3">
          <PlateVerifyField
            value={plate.car.plateNumber}
            onChange={plate.onPlateChange}
            onVerify={plate.verify}
            checking={plate.checking}
            verified={plate.verified}
            error={plate.plateError}
          />
        </FormSection>

        {plate.verified ? (
          <FormSection title={t('createAuction.section2Title')} description={t('createAuction.section2Description')} className="animate-fade-up">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 min-w-0">
              <CarDetailsFields
                car={plate.car}
                setCar={plate.setCar}
                lockedFields={plate.lockedFields}
                handleCarChange={plate.handleCarChange}
                categories={categories}
              />
              <div className="md:col-span-2">
                <ImagePicker images={images} onChange={setImages} max={maxListingImages} allowUrl />
              </div>
              <Field label={t('createAuction.startingBid')}>
                <input type="text" inputMode="numeric" value={startPrice} onChange={handleStartPriceChange} required className={INPUT_CLASS} />
              </Field>
              <Field label={t('createAuction.reservePrice')} hint={t('createAuction.reservePriceHint')}>
                <input type="text" inputMode="numeric" value={reservePrice} onChange={formatInto(setReservePrice)} className={INPUT_CLASS} />
              </Field>
              <Field label={t('createAuction.buyNowPrice')} hint={t('createAuction.buyNowPriceHint')}>
                <input type="text" inputMode="numeric" value={buyNowPrice} onChange={formatInto(setBuyNowPrice)} className={INPUT_CLASS} />
              </Field>
              <ScheduleFields schedule={schedule} />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn-shine w-full min-h-tap py-2 rounded-lg text-white bg-blue-600 hover:bg-blue-700 transition disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {loading ? t('createAuction.submitting') : t('createAuction.createAuctionButton')}
            </button>
          </FormSection>
        ) : (
          <p className="text-sm md:text-base text-center font-semibold text-amber-700">{t('createAuction.pleaseVerifyPlateFirst')}</p>
        )}
      </form>
    </section>
  );
}
