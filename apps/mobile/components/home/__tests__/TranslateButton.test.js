import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { Alert, StyleSheet } from 'react-native';
import TranslateButton from '../TranslateButton';
import useTranslationInputStore from '@/stores/translationInputStore';
import useTranslateButtonStore from '@/stores/translateButtonStore';
import usePagerStore from '@/stores/pagerStore';
import useSubscriptionStatusStore from '@/stores/subscriptionStatusStore';
import useTranslationStore from '@/stores/translationStore';
import useTransformationOperationStore from '@/stores/transformationOperationStore';

jest.mock('@/assets/icons/arrow-right.svg', () => 'ArrowIcon');
jest.mock('@/assets/icons/repeat.svg', () => 'RepeatIcon');
jest.mock('@/assets/icons/square.svg', () => 'StopIcon');
jest.mock('@/assets/icons/more-horizontal.svg', () => 'LoadingIcon');
jest.mock('react-native-gesture-handler', () => ({ Pressable: 'Pressable' }));
jest.mock('react-native-reanimated', () => ({
    __esModule: true,
    default: { View: require('react-native').View },
    useAnimatedStyle: (callback) => callback(),
}));
jest.mock('@/providers/AuthStateProvider', () => ({
    useAuthState: () => ({
        status: mockAuthStatus,
        userId: mockAuthStatus === 'authenticated' ? 'user_1' : null,
        sessionUserId: mockAuthStatus === 'signed_out' ? null : 'user_1',
    }),
}));
jest.mock('expo-router', () => ({
    ...jest.requireActual('expo-router'),
    useRouter: () => ({ push: mockPush }),
}));
jest.mock('@/stores/localModelStore', () => ({
    __esModule: true,
    default: (selector) => selector({ isEnabled: mockLocalEnabled }),
}));
jest.mock('@/lib/haptics', () => ({
    triggerErrorHaptic: jest.fn(),
    triggerMediumImpactHaptic: jest.fn(),
}));
jest.mock('@/stores/translationStore', () => ({
    __esModule: true,
    default: require('zustand').create(() => ({
        lastInput: 'Hello',
        sendMessage: jest.fn(),
        stopStream: jest.fn(),
    })),
}));

const mockPush = jest.fn();
let mockAuthStatus;
let mockLocalEnabled;
let renderer;

function setSubscriptionAccess(authStatus, hasActiveSubscription, isActivating = false) {
    mockAuthStatus = authStatus;
    useSubscriptionStatusStore.setState({
        userId: authStatus === 'signed_out' ? null : 'user_1',
        status: isActivating
            ? 'activating'
            : hasActiveSubscription === null ? 'checking' : hasActiveSubscription ? 'active' : 'inactive',
        hasActiveSubscription,
    });
}

beforeEach(() => {
    setSubscriptionAccess('authenticated', true);
    mockLocalEnabled = false;
    usePagerStore.setState({ singleScreen: true, pos: 0, newPos: 0 });
    useTranslateButtonStore.setState({ state: 'next' });
    useTranslationInputStore.getState().setText('Hello', 5);
    useTranslationStore.setState({ lastInput: 'Hello' });
    useTransformationOperationStore.setState({ operation: 'translate', translateThenRespell: false });
    jest.clearAllMocks();
});
afterEach(() => {
    act(() => renderer?.unmount());
    jest.restoreAllMocks();
});

function renderButton(progress = 0) {
    act(() => {
        renderer = create(<TranslateButton pagerProgress={{ get: () => progress }} />);
    });
}

function iconOpacity(name) {
    return StyleSheet.flatten(renderer.root.findByType(name).parent.props.style).opacity;
}

it.each(['translate', 'respell'])('updates the repeat icon and submits edited input for %s', (operation) => {
    useTransformationOperationStore.setState({ operation });
    renderButton();
    expect(iconOpacity('RepeatIcon')).toBe(1);
    expect(iconOpacity('ArrowIcon')).toBe(0);

    act(() => useTranslationInputStore.getState().setText('Edited', 6));
    expect(iconOpacity('RepeatIcon')).toBe(0);
    expect(iconOpacity('ArrowIcon')).toBe(1);
    act(() => renderer.root.findByType('Pressable').props.onPress());
    expect(useTranslationStore.getState().sendMessage).toHaveBeenCalledWith('Edited');

    act(() => useTranslationInputStore.getState().setText('Hello', 5));
    expect(iconOpacity('RepeatIcon')).toBe(1);
});

it('keeps blank input disabled and shows the arrow before any translation', () => {
    useTranslationStore.setState({ lastInput: null });
    useTranslationInputStore.getState().setText('', 0);
    renderButton();
    expect(iconOpacity('ArrowIcon')).toBe(1);
    expect(renderer.root.findByType('Pressable').props.disabled).toBe(true);
});

it('keeps loading and stop controls while input matches', () => {
    useTranslateButtonStore.setState({ state: 'loading' });
    renderButton();
    expect(renderer.root.findAllByType('RepeatIcon')).toHaveLength(0);
    expect(renderer.root.findAllByType('LoadingIcon')).toHaveLength(1);
    act(() => useTranslateButtonStore.setState({ state: 'stop' }));
    expect(renderer.root.findAllByType('StopIcon')).toHaveLength(1);
    act(() => renderer.root.findByType('Pressable').props.onPress());
    expect(useTranslationStore.getState().stopStream).toHaveBeenCalledTimes(1);
});

it('preserves pager-driven icons in two-page mode', () => {
    usePagerStore.setState({ singleScreen: false });
    renderButton(0.75);
    expect(iconOpacity('RepeatIcon')).toBe(0.75);
    expect(iconOpacity('ArrowIcon')).toBe(0.25);
});

it('repeats the previous input from the result page', () => {
    usePagerStore.setState({ singleScreen: false, pos: 1, newPos: 1 });
    useTranslateButtonStore.setState({ state: 'repeat' });
    useTranslationInputStore.getState().setText('Edited', 6);
    renderButton(1);

    act(() => renderer.root.findByType('Pressable').props.onPress());

    expect(useTranslationStore.getState().sendMessage).toHaveBeenCalledWith('Hello');
});

it.each([
    ['translate', false, 'Online translation requires Polyglot. You can translate locally for free with a downloaded model.'],
    ['respell', false, 'Online respelling is included with a Polyglot subscription.'],
    ['respell', true, 'Using translate & respell online requires a Polyglot subscription.'],
])('blocks online %s (combined: %s) and opens Polyglot for an inactive account', (operation, translateThenRespell, message) => {
    setSubscriptionAccess('authenticated', false);
    useTransformationOperationStore.setState({ operation, translateThenRespell });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    renderButton();
    act(() => renderer.root.findByType('Pressable').props.onPress());

    expect(useTranslationStore.getState().sendMessage).not.toHaveBeenCalled();
    const [title, alertMessage, buttons] = alert.mock.calls[0];
    expect(title).toBe('Subscription required');
    expect(alertMessage).toBe(message);
    buttons.find((button) => button.text === 'View Polyglot').onPress();
    expect(mockPush).toHaveBeenCalledWith('/settings-modal/subscription');
});

it.each([
    ['checking', null, false, 'Checking Polyglot access'],
    ['authenticated', null, false, 'Checking Polyglot access'],
    ['authenticated', false, true, 'Polyglot is activating'],
    ['signed_out', false, false, 'Sign in required'],
])('explains why a combined request is blocked for %s with access %s and activation %s', (authStatus, access, activating, title) => {
    setSubscriptionAccess(authStatus, access, activating);
    useTransformationOperationStore.setState({ operation: 'respell', translateThenRespell: true });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    renderButton();
    act(() => renderer.root.findByType('Pressable').props.onPress());

    expect(useTranslationStore.getState().sendMessage).not.toHaveBeenCalled();
    const [alertTitle, message, buttons] = alert.mock.calls[0];
    expect(alertTitle).toBe(title);
    expect(message).toContain('online translate & respell');
    if (authStatus === 'signed_out') {
        buttons.find((button) => button.text === 'Sign in').onPress();
        expect(mockPush).toHaveBeenCalledWith('/auth');
    } else {
        expect(buttons).toBeUndefined();
    }
});

it.each(['signed_out', 'authenticated'])('runs local translation without a subscription when %s', (authStatus) => {
    setSubscriptionAccess(authStatus, false);
    mockLocalEnabled = true;
    usePagerStore.setState({ singleScreen: false });
    renderButton();
    act(() => renderer.root.findByType('Pressable').props.onPress());

    expect(useTranslationStore.getState().sendMessage).toHaveBeenCalledWith('Hello');
    expect(usePagerStore.getState().newPos).toBe(0);
});
